import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Money arithmetic never becomes float arithmetic again.
 *
 * This is the one rule Phase 5 states outright, and the one that cannot be
 * caught by a normal test: `0.1 + 0.2` is `0.30000000000000004` in IEEE-754,
 * so a ledger built on floats drifts by fractions of a paisa per row. The
 * drift compounds silently, every unit test still passes, and the first person
 * to notice is whoever reconciles a payout against a bank statement months
 * later — by which point the error is spread across thousands of rows and
 * there is no way to say which are wrong.
 *
 * So the guard is structural, like `page-gates.test.ts`: it reads the money
 * source and fails on the patterns that reintroduce floats. A reviewer caught
 * several of these by hand in the first pass; a test catches them every time.
 *
 * It is deliberately narrow. Dates, row counts and ratios are not money and
 * are allowed to be numbers — the allow-list below names every such case, so
 * adding one is a deliberate act somebody reviews rather than a silent
 * exception.
 */

const ROOT = process.cwd();

/** Files where an amount could plausibly be mishandled. */
const MONEY_DIRS = [
  "src/lib/money",
  "src/lib/packages",
  "src/app/admin/payments",
  "src/app/admin/refunds",
  "src/app/admin/payouts",
  "src/app/admin/approvals",
  "src/app/admin/packages",
  "src/app/admin/invoices",
  "src/app/admin/reconciliation",
  "src/app/admin/finance",
  "src/app/api/money",
  // The public checkout: the open-amount lane turns a typed figure into the
  // gateway's minor units and a Payment row.
  "src/app/api/payment",
];

/** Money modules under `_lib`, which also holds plenty of non-money code. */
const MONEY_LIB_FILES = [
  "src/app/admin/_lib/payment-actions.ts",
  "src/app/admin/_lib/payments.ts",
  "src/app/admin/_lib/payout-actions.ts",
  "src/app/admin/_lib/package-actions.ts",
  "src/app/admin/_lib/invoice-actions.ts",
  "src/app/admin/_lib/commission-admin.ts",
  "src/app/admin/_lib/reconcile-actions.ts",
  // Not a money module, but it sums Payment amounts onto a student
  // record and did it with floats until Phase 5 revisited it.
  "src/app/admin/_lib/student-360.ts",
];

/**
 * Lines allowed to convert a Decimal to a number.
 *
 * Each needs a REASON, not just a location. A number is fine when it is not an
 * amount (a date, a count, a ratio) or when it is the last step before a
 * display or wire format that cannot take a Decimal.
 */
const ALLOWED: Array<{ file: string; contains: string; why: string }> = [
  {
    file: "src/lib/money/decimal.ts",
    // Anchored to the line the scan actually flags. `Intl.NumberFormat` opens
    // the call several lines above, so keying on it exempted nothing.
    contains: ".format(Number(amount.toFixed(",
    why: "formatMoney: Intl cannot format a Decimal. The last step before display, after the value has already been rounded exactly.",
  },
  {
    file: "src/lib/money/decimal.ts",
    contains: "const minor = Number(amount.toDecimalPlaces(scale, ROUNDING)",
    why: "toMinorUnits: Razorpay's JSON takes minor units as an integer. Rounded to the currency's scale first, so toFixed(0) is an exact integer string, then range-checked with Number.isSafeInteger.",
  },
  {
    file: "src/app/api/payment/route.ts",
    contains: '.number({ message: "Enter the amount as a number" })',
    why: "zod's number() is the parser for the typed figure, not a conversion of a Decimal; the value goes through toMoney before any arithmetic and reaches the gateway via toMinorUnits.",
  },
  {
    file: "src/app/admin/_lib/payments.ts",
    contains: "toMinorUnits",
    why: "Razorpay's JSON takes paise as an integer. Converted from an exact integer string and range-checked with Number.isSafeInteger.",
  },
];

function walk(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  let entries: string[];
  try {
    entries = readdirSync(absolute);
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(absolute, entry);
    const relative = path.join(dir, entry).replace(/\\/g, "/");
    if (statSync(full).isDirectory()) {
      // Tests assert ON the arithmetic and legitimately compare numbers.
      if (entry === "__tests__") continue;
      out.push(...walk(relative));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(relative);
  }
  return out;
}

function moneyFiles(): string[] {
  const fromDirs = MONEY_DIRS.flatMap((dir) => walk(dir));
  const fromFiles = MONEY_LIB_FILES.filter((file) => {
    try {
      statSync(path.join(ROOT, file));
      return true;
    } catch {
      return false;
    }
  });
  return [...new Set([...fromDirs, ...fromFiles])].sort();
}

const FILES = moneyFiles();

/** A line is exempt when an allow-list entry names its file and matches it. */
function isAllowed(file: string, line: string): boolean {
  return ALLOWED.some((entry) => file.endsWith(entry.file) && line.includes(entry.contains));
}

type Hit = { file: string; line: number; text: string };

function scan(pattern: RegExp, skip?: (line: string) => boolean): Hit[] {
  const hits: Hit[] = [];
  for (const file of FILES) {
    const source = readFileSync(path.join(ROOT, file), "utf8").split("\n");
    source.forEach((text, index) => {
      const trimmed = text.trim();
      // Comments explain the rule constantly; they are not code.
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
      if (!pattern.test(text)) return;
      if (skip?.(text)) return;
      if (isAllowed(file, text)) return;
      hits.push({ file, line: index + 1, text: trimmed.slice(0, 120) });
    });
  }
  return hits;
}

function format(hits: Hit[]): string[] {
  return hits.map((hit) => `${hit.file}:${hit.line}  ${hit.text}`);
}

describe("the money surface is scanned at all", () => {
  it("finds the money files, so a broken walk cannot pass vacuously", () => {
    expect(FILES.length).toBeGreaterThan(10);
    expect(FILES).toContain("src/lib/money/ledger.ts");
    expect(FILES).toContain("src/lib/money/commission.ts");
  });
});

describe("no float arithmetic on money", () => {
  it("never parses an amount with parseFloat", () => {
    // `parseFloat("0.1")` is a float the moment it exists. There is no
    // recovering the precision afterwards.
    expect(format(scan(/\bparseFloat\s*\(/))).toEqual([]);
  });

  it("never converts a Decimal to a number outside the allow-list", () => {
    /**
     * `Number(someDecimal)` is the single most common way a float gets back
     * in: it looks harmless, typechecks, and every existing test still passes
     * because the drift is in the fifteenth decimal place.
     *
     * Matched on the names amounts actually carry in this codebase rather than
     * on `Number(` generally, which would flag every page number and row count.
     */
    const amountish =
      /\bNumber\s*\(\s*[^)]*\b(amount|gross|net|commission|rate|total|price|fee|tax|balance|payable|paid|refund|debit|credit)/i;
    expect(format(scan(amountish))).toEqual([]);
  });

  it("never calls toFixed on a float", () => {
    /**
     * `Decimal.toFixed()` is exact and is how amounts reach the database.
     * `(someNumber).toFixed()` is the float version and rounds wrongly at the
     * boundary: `(1.005).toFixed(2)` is "1.00", not "1.01", because 1.005 is
     * not representable in binary.
     *
     * Written as "what is plainly a NUMBER", not "what is plainly a Decimal".
     * The first attempt enumerated Decimal-looking names and flagged four
     * correct lines — `minor.toFixed(0)`, `debits.toFixed(2)` and two call
     * results — because no name list survives contact with real code. The
     * hazard has a short, closed shape; the safe case does not.
     */
    const floatReceiver = new RegExp(
      [
        // a numeric literal: (1.005).toFixed(2)
        String.raw`\(\s*-?\d[\d_.]*\s*\)\s*\.\s*toFixed\s*\(`,
        String.raw`\bNumber\s*\([^)]*\)\s*\.\s*toFixed\s*\(`,
        String.raw`\bparseFloat\s*\([^)]*\)\s*\.\s*toFixed\s*\(`,
      ].join("|"),
    );
    expect(format(scan(floatReceiver))).toEqual([]);
  });

  it("never does bare arithmetic between two amount-named values", () => {
    /**
     * The direct version of the rule: `gross - commission` on numbers drifts.
     * On Decimals it is a type error, so anything matching here is either a
     * genuine float operation or a name that reads like money and is not —
     * and the second is worth renaming either way.
     *
     * String concatenation and template literals are excluded: `"x" + total`
     * is formatting, not arithmetic.
     */
    const pair =
      /\b(gross|net|commission|amount|total|fee|tax|balance|payable|subtotal|[a-zA-Z]*Amount|[a-zA-Z]*Total)\b\s*[-*/]\s*\b(gross|net|commission|amount|total|fee|tax|balance|payable|subtotal|[a-zA-Z]*Amount|[a-zA-Z]*Total)\b/;
    const hits = scan(pair, (line) => line.includes("`") || /["']/.test(line));
    expect(format(hits)).toEqual([]);
  });

  it("keeps every allow-list entry honest", () => {
    // An exemption for a line that no longer exists is stale, and a stale
    // exemption is how the next one gets waved through.
    const stale = ALLOWED.filter((entry) => {
      try {
        const source = readFileSync(path.join(ROOT, entry.file), "utf8");
        return !source.includes(entry.contains);
      } catch {
        return true;
      }
    });
    expect(stale.map((entry) => `${entry.file} :: ${entry.contains}`)).toEqual([]);

    for (const entry of ALLOWED) {
      expect(entry.why.length, `${entry.file} needs a real reason`).toBeGreaterThan(30);
    }
  });
});

describe("amounts reach the database as strings", () => {
  it("never writes a raw number into a Decimal column", () => {
    /**
     * Prisma accepts a number for a Decimal column and converts it — through
     * a float. `toStored()` / `.toFixed(2)` produce the exact string instead.
     *
     * Caught by looking for a Decimal-typed field assigned a bare numeric
     * literal with a decimal point, which is how it looks when somebody
     * hardcodes an amount.
     */
    const rawNumberToDecimalColumn =
      /\b(amount|gross|net|commission|grossAmount|netAmount|ratePerSession|percentage|flatFee|debit|credit|tax)\s*:\s*-?\d+\.\d+\s*[,}]/;
    expect(format(scan(rawNumberToDecimalColumn))).toEqual([]);
  });
});
