/**
 * Which keys carry money, and a deep redactor for the JSON a log screen shows.
 *
 * Import-free on purpose, like `capabilities.ts`: the rule builder is a client
 * component and reads the same names to leave money fields out of its pickers.
 *
 * A money value without `money.view` must never reach the browser. The columns
 * a page selects are gated where it selects them; this file is for the places
 * that render a stored blob instead — an audit row's before/after images and
 * metadata, an automation trace, an integration payload — where nobody chose
 * the keys and the only safe filter is by name.
 */

/**
 * Money columns per Prisma model, read from `database/prisma/schema.prisma`.
 *
 * `__tests__/money-fields.test.ts` scans the schema and fails when a column
 * that looks like money is neither listed here nor excused there, and when a
 * name listed here is not a column — so this cannot fall behind a migration.
 */
export const MONEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Tutor: ["hourlyRate", "payoutMinimum", "payoutMethod", "payoutUpiId", "bankDetailsAddedAt", "payouts", "bankAccount"],
  TutorBankAccount: ["accountName", "accountMask", "ifsc", "bankName", "secret"],
  JobApplication: ["expectedCompensation"],
  Lead: ["value"],
  Payment: ["amount", "gatewayPaymentId", "bankReference", "refunds"],
  Refund: ["amount", "gatewayRefundId"],
  Invoice: ["amount", "tax"],
  TuitionPackage: ["ratePerSession"],
  TeachingSession: ["cancellationFee"],
  TutorSubscription: ["priceAmount"],
  TutorProposal: ["rate"],
  Payout: ["grossAmount", "commission", "netAmount", "reference"],
  CommissionRule: ["percentage", "flatFee"],
  LedgerEntry: ["debit", "credit"],
  SettlementRecord: ["settlementRef", "gatewayPaymentId", "amount", "fee", "tax"],
  FxRate: ["rate"],
  User: ["refundRequests"],
  StaffMember: ["refundsRequested", "refundsApproved", "payoutsApproved"],
  ResProduct: ["priceUsd", "priceInr"],
  ResOrder: ["amount", "amountMinor", "gatewayOrderId", "gatewayPaymentId"],
};

/**
 * What `money.rates` opens without `money.view`: what a tutor charges and what
 * a package or plan costs. Everything else in `MONEY_FIELDS` is `money.view`.
 */
const RATE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Tutor: ["hourlyRate"],
  TuitionPackage: ["ratePerSession"],
  TutorSubscription: ["priceAmount"],
  TutorProposal: ["rate"],
  ResProduct: ["priceUsd", "priceInr"],
};

/**
 * Audit METADATA keys that are money about one model but are not its columns:
 * a new package's `value`, the bank `reference` on a settled refund. Scoped,
 * because a setting's `value` and a document's `reference` are not money.
 */
const METADATA_FIELDS: Readonly<Record<string, readonly string[]>> = {
  TuitionPackage: ["value"],
  Refund: ["reference"],
};

/** Money under any model: metadata names no word below catches. */
const ANYWHERE = new Set(["tutorShare", "topUpValue", "remainingBefore"]);

/**
 * A word that makes a key money wherever it appears: `netAmount` in a payout's
 * after-image, `fromTutorPayable` in a refund's metadata, `amount_refunded` in a
 * gateway payload. Whole camelCase / snake_case words, not substrings, so
 * `feedback` is not a fee, `groupId` is not a UPI handle and `generatedAt` is
 * not a rate. `total` is left out: nearly every total here is a row count.
 */
const MONEY_WORDS = new Set([
  "amount", "amounts", "price", "prices", "pricing", "rate", "rates", "fee", "fees",
  "commission", "commissions", "payout", "payouts", "payable", "balance", "balances",
  "salary", "salaries", "bank", "ifsc", "upi", "vpa", "gateway", "compensation",
  "refund", "refunds", "tax", "taxes", "debit", "credit", "discount", "cost", "costs",
  // "earns" (an attendance mark's `tutorEarns`), not "earned": `earnedForMonth`
  // and `earnedAt` are a month and a date.
  "earnings", "earns", "gross", "net",
]);

function words(key: string): string[] {
  return key.split(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/).map((word) => word.toLowerCase());
}

/** Whether `key` holds money, on `model` when the model is known. */
export function isMoneyKey(key: string, model?: string | null): boolean {
  if (model && (MONEY_FIELDS[model]?.includes(key) || METADATA_FIELDS[model]?.includes(key))) return true;
  return ANYWHERE.has(key) || words(key).some((word) => MONEY_WORDS.has(word));
}

/** The capability a money key needs, or null when it is not money. */
export function moneyCapabilityFor(key: string, model?: string | null): "money.view" | "money.rates" | null {
  if (model && RATE_FIELDS[model]?.includes(key)) return "money.rates";
  return isMoneyKey(key, model) ? "money.view" : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * `value` with every money key removed, at any depth. A copy; the stored row is
 * untouched. Keys are dropped rather than blanked: a `"amount": "hidden"` still
 * says there was an amount, and the rule is that nothing about it is sent.
 *
 * Name-based, so money written into a free-text sentence is not caught — the
 * same limit `maskRecord` has for contact details.
 */
export function redactMoney<T>(value: T, model?: string | null): T {
  return strip(value, model ?? null) as T;
}

function strip(value: unknown, model: string | null): unknown {
  if (Array.isArray(value)) return value.map((item) => strip(item, model));
  if (!isPlainObject(value)) return value;
  // `fromEntries`, not assignment: a `__proto__` key in stored JSON must stay
  // an own key, never become this object's prototype.
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isMoneyKey(key, model))
      .map(([key, inner]) => [key, strip(inner, model)]),
  );
}

/**
 * A currency symbol, a coded amount ("AED 1,500.00": formatMinor always writes
 * the symbol or the code), or a percentage charge ("50% of the class value").
 * A bare "4.30" is not money: staff type times into their cancel reasons.
 */
const MONEY_IN_SENTENCE = /[₹$€£]|\b[A-Z]{3} \d[\d,]*\.\d{2}(?!\d)|%\s*of\b|\bcharged\b[^.]*%/;

/**
 * A student's late cancel or move stored the quote they saw, fee and all
 * ("You will be charged 50% of the class value: ₹750.00."), in the session's
 * note and the demo's cancel reason. For a viewer without `money.rates` every
 * sentence carrying money goes; the window and any typed note stay.
 */
export function noteWithoutMoney(note: string | null): string | null {
  if (!note) return note;
  const kept = note
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !MONEY_IN_SENTENCE.test(sentence))
    .join(" ")
    .replace(/^—\s*/, "")
    .trim();
  return kept || null;
}
