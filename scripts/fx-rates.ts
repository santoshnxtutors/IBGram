/**
 * Load exchange rates into `FxRate`.
 *
 * Rates are fetched HERE, by a script somebody runs, and never by a page at
 * render time. Two reasons: a report that calls a third party breaks when that
 * third party does, and an accounting figure that changes between two
 * refreshes of the same page is not a figure anybody can act on.
 *
 * EVERY currency the provider returns is stored, not only the ones already
 * seen in `Payment`. The first design was narrower and wrong: a first-ever
 * payment in AED would have had no rate on the day it arrived and would have
 * been reported unconvertible until somebody noticed and re-ran this. The
 * provider returns its whole table in the same single request, so covering
 * every currency costs one call either way — the difference is a few hundred
 * small rows a day, which is nothing to Postgres, and it is the difference
 * between "any currency converts" and "the ones we thought of convert".
 *
 * Idempotent: one row per (currency, date), upserted. Running it twice in a
 * day changes nothing the second time.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/fx-rates.ts            # rehearse
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/fx-rates.ts --write
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/fx-rates.ts --write --set USD=93.85,SAR=25.03
 *
 * `--set` writes rates by hand and skips the network, for an offline run or to
 * correct a bad fetch.
 *
 * NOTE: `database/migrations/phase6/002-fx-rates.sql` must be applied first.
 * Without the table this fails with "FxRate does not exist", which is the
 * right failure — it is not going to invent a place to put rates.
 */
import { config } from "dotenv";

config();

const WRITE = process.argv.includes("--write");
const BASE = "INR";

/** `--set USD=93.85,SAR=25.03` */
function manualRates(): Map<string, number> {
  const index = process.argv.findIndex((a) => a === "--set" || a.startsWith("--set="));
  const out = new Map<string, number>();
  if (index === -1) return out;

  const raw = process.argv[index].startsWith("--set=")
    ? process.argv[index].slice("--set=".length)
    : (process.argv[index + 1] ?? "");

  for (const pair of raw.split(",")) {
    const [code, value] = pair.split("=");
    const rate = Number(value);
    if (code && Number.isFinite(rate) && rate > 0) out.set(code.trim().toUpperCase(), rate);
  }
  return out;
}

/**
 * Fetch "1 unit of X = N INR" for every currency the provider lists.
 *
 * open.er-api.com is free, needs no key, and covers the codes this business
 * uses including SAR. The request carries no customer or project data — it
 * names a base currency and nothing else.
 */
async function fetchRates(): Promise<Map<string, number>> {
  const out = new Map<string, number>();

  const response = await fetch("https://open.er-api.com/v6/latest/" + BASE, {
    signal: AbortSignal.timeout(20_000),
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error("rate provider answered HTTP " + response.status);

  const payload = (await response.json()) as { result?: string; rates?: Record<string, number> };
  if (payload.result !== "success" || !payload.rates) throw new Error("rate provider returned no rates");

  for (const [code, perBase] of Object.entries(payload.rates)) {
    // Codes come from a third party, so they are checked, not trusted.
    if (!/^[A-Z]{3}$/.test(code) || code === BASE) continue;
    // The API gives INR -> X. We store X -> INR, so invert. Guard the divide:
    // a zero or missing rate must not become Infinity and silently inflate
    // every figure converted with it.
    if (!Number.isFinite(perBase) || perBase <= 0) continue;
    out.set(code, 1 / perBase);
  }
  return out;
}

async function main() {
  const { prisma } = await import("@/lib/db");

  console.log(WRITE ? "\n=== FX RATES - WRITING ===\n" : "\n=== FX RATES - REHEARSAL (no --write) ===\n");

  /* ---- which currencies is money actually denominated in? -------------- */
  const used = await prisma.payment.groupBy({ by: ["currency"], _count: { _all: true } });
  const inUse = [
    ...new Set(
      used
        .map((row) => (row.currency ?? "").trim().toUpperCase())
        .filter((code) => /^[A-Z]{3}$/.test(code) && code !== BASE),
    ),
  ].sort();

  console.log("  base currency       " + BASE);
  console.log("  currencies in use   " + (inUse.length ? inUse.join(", ") : "(none besides " + BASE + ")"));
  console.log("  loading             every currency the provider lists");
  // Deliberately no early return when only INR is in use: the whole point is
  // that a rate already exists before the first payment in a new currency
  // arrives.

  /* ---- where do the rates come from? ----------------------------------- */
  const manual = manualRates();
  let rates: Map<string, number>;
  let source: string;

  if (manual.size > 0) {
    rates = manual;
    source = "manual";
    console.log("  source              manual (--set)");
  } else {
    try {
      rates = await fetchRates();
      source = "open.er-api.com";
      console.log("  source              open.er-api.com");
    } catch (error) {
      console.log("\n  Could not fetch rates: " + (error instanceof Error ? error.message : error));
      console.log("  Re-run with --set USD=93.85,SAR=25.03 to enter them by hand.\n");
      await prisma.$disconnect();
      process.exitCode = 1;
      return;
    }
  }

  // Date only, no time: rates are daily, and a timestamp would create a new
  // row on every run instead of correcting the day's existing one.
  const today = new Date();
  const asOf = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));

  console.log("  as of               " + asOf.toISOString().slice(0, 10));
  console.log("  rates available     " + rates.size + " currencies");
  console.log("");

  let written = 0;
  for (const code of [...rates.keys()].sort()) {
    const rate = rates.get(code)!;

    // Only in-use currencies are printed; the rest are stored silently. Three
    // hundred lines of rates nobody is owed money in would bury the two that
    // matter.
    if (inUse.includes(code)) {
      console.log("  " + code.padEnd(6) + "1 " + code + " = " + rate.toFixed(4) + " " + BASE + "   <- in use");
    }

    if (WRITE) {
      await prisma.fxRate.upsert({
        where: { currency_asOf: { currency: code, asOf } },
        // `toFixed(8)` matches the column scale and reaches Prisma as a string,
        // so a rate never travels through a float on its way into the database.
        create: { currency: code, rate: rate.toFixed(8), asOf, source },
        update: { rate: rate.toFixed(8), source },
      });
      written += 1;
    }
  }

  const missing = inUse.filter((code) => !rates.has(code));
  if (missing.length > 0) {
    console.log("\n  No rate for a currency in use: " + missing.join(", "));
    console.log("  Those amounts are reported unconvertible rather than guessed at 1.0.");
  }

  /* ---- show the effect on real revenue --------------------------------- */
  if (WRITE) {
    console.log("\n  stored              " + written + " rates");

    const { sumInBase } = await import("@/lib/money/fx");
    const paid = await prisma.payment.findMany({
      where: { status: "paid" },
      select: { amount: true, currency: true, paidAt: true, createdAt: true },
    });
    const summed = await sumInBase(
      paid.map((p) => ({ amount: p.amount as never, currency: p.currency, on: p.paidAt ?? p.createdAt })),
    );

    console.log("\n=== PAID REVENUE, CONVERTED ===\n");
    for (const row of summed.byCurrency) {
      console.log(
        "  " + row.currency.padEnd(6) + String(row.rows).padStart(4) + " rows  " + row.amount.toFixed(2),
      );
    }
    console.log("\n  total in " + BASE + "       " + summed.total.toFixed(2));
    console.log("  converted rows      " + summed.converted + " of " + paid.length);
    if (summed.approximateRows > 0) {
      console.log(
        "  approximate         " + summed.approximateRows +
          " row(s) used a rate from after their own date",
      );
    }
    if (summed.missing.length > 0) {
      console.log("  UNCONVERTED         " + summed.missing.map((m) => m.currency + " x" + m.rows).join(", "));
    }
    console.log("");
  } else {
    console.log("\n  Rehearsal only. Re-run with --write to store these.\n");
  }

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
