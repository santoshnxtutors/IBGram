/**
 * Today's exchange rates, loaded once a day by the tick.
 *
 * The plan checkout charges in the currency the buyer picks, converted from the
 * tutor's own price at the stored rate, so a month-old rate is a wrong price.
 * `scripts/fx-rates.ts` loads the same table by hand and shares the fetch.
 *
 * No top-level database import: the script imports `fetchInrRates` before it
 * has loaded `.env`.
 */

/**
 * "1 X = N INR" for every currency open.er-api.com lists. Free, no key, and
 * the request names a base currency and nothing else, so no customer or
 * project data leaves the box.
 */
export async function fetchInrRates(): Promise<Map<string, number>> {
  const out = new Map<string, number>();

  const response = await fetch("https://open.er-api.com/v6/latest/INR", {
    signal: AbortSignal.timeout(20_000),
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error("rate provider answered HTTP " + response.status);

  const payload = (await response.json()) as { result?: string; rates?: Record<string, number> };
  if (payload.result !== "success" || !payload.rates) throw new Error("rate provider returned no rates");

  for (const [code, perBase] of Object.entries(payload.rates)) {
    // Codes come from a third party, so they are checked, not trusted.
    if (!/^[A-Z]{3}$/.test(code) || code === "INR") continue;
    // The API gives INR -> X; the table stores X -> INR. A zero or missing rate
    // must not become Infinity and silently inflate every converted figure.
    if (!Number.isFinite(perBase) || perBase <= 0) continue;
    out.set(code, 1 / perBase);
  }
  return out;
}

/** Store today's rates unless they are already stored, so the five-minute tick fetches once a day. */
export async function refreshFxRates(now: Date) {
  const { prisma } = await import("@/lib/db");
  // Date only: rates are daily, and `asOf` is a date column.
  const asOf = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if ((await prisma.fxRate.count({ where: { asOf } })) > 0) return { skipped: "today's rates are already stored" };

  // ponytail: a provider outage retries every tick (288 calls a day at worst); add a backoff if that ever matters.
  const rates = await fetchInrRates();
  const { count } = await prisma.fxRate.createMany({
    // `toFixed(8)` matches the column scale and reaches Prisma as a string, never a float.
    data: [...rates].map(([currency, rate]) => ({ currency, rate: rate.toFixed(8), asOf, source: "open.er-api.com" })),
    skipDuplicates: true,
  });
  return { stored: count, asOf: asOf.toISOString().slice(0, 10) };
}
