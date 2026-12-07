/**
 * Invoice numbers.
 *
 * `Invoice.number` is `@unique` and human-facing: an auditor reads it, a parent
 * quotes it on a bank transfer, and a duplicate is the kind of thing an audit
 * stops on. So the number has to be unique, and it has to LOOK gapless —
 * `INV-2026-000123` followed by `INV-2026-000124`.
 *
 * The obvious way to get that is to read the current maximum and add one. That
 * races by design: two operators issuing an invoice in the same second both
 * read 122, both write 123, and one of them gets a unique-violation error page
 * after the work was done. There is no transaction isolation level that fixes
 * it without serialising every invoice creation.
 *
 * So the database decides, not us. We propose a number, try to insert it, and
 * if Postgres says that one is taken we propose the next. The unique index is
 * the arbiter — which is what a unique index is for — and the proposal only has
 * to be a good GUESS. `withNumber` is that loop, and it takes the insert as a
 * callback so the collision path can be tested without a database.
 *
 * ponytail: a Postgres sequence would make the first guess right every time.
 * That needs a schema change, which this phase does not own; swap to
 * `nextval()` if the retry ever shows up as contention rather than as an
 * occasional second attempt.
 */

/** `INV-2026-000123`: six digits, so the width does not change until 1,000,000. */
export const SEQUENCE_DIGITS = 6;

export const INVOICE_PREFIX = "INV";

export class InvoiceNumberError extends Error {}

/**
 * The year an invoice belongs to, in Asia/Kolkata.
 *
 * Not `getUTCFullYear()`. An invoice issued at 00:30 IST on 1 January is a
 * January invoice to everybody who will ever read it, and UTC would file it
 * under the previous year — one row in the wrong year's numbering run, found
 * at the next audit.
 */
export function invoiceYear(at: Date): number {
  const year = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
  }).format(at);
  return Number.parseInt(year, 10);
}

/** Every number for a year shares this, so counting a year's invoices is a prefix scan. */
export function invoiceNumberPrefix(year: number): string {
  return `${INVOICE_PREFIX}-${year}-`;
}

/**
 * Format one number. Refuses rather than producing a malformed one: a number
 * is the handle somebody uses to find a payment, and `INV-2026-NaN` would be
 * accepted by the unique index exactly once and then collide forever.
 */
export function invoiceNumber(year: number, sequence: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new InvoiceNumberError(`Not an invoice year: ${year}`);
  }
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new InvoiceNumberError(`Not an invoice sequence: ${sequence}`);
  }
  return `${invoiceNumberPrefix(year)}${String(sequence).padStart(SEQUENCE_DIGITS, "0")}`;
}

/**
 * Was this insert refused because the number is already taken?
 *
 * Matched on Prisma's code and, when the driver names the fields, on the
 * `number` column specifically — never on message text, and never by catching
 * everything. This predicate decides whether to RETRY, so a yes to the wrong
 * error would loop over a genuine failure (a missing foreign key, say) up to
 * the attempt limit and then report a numbering problem that was never the
 * problem.
 */
export function isNumberTaken(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { code?: unknown }).code !== "P2002") return false;

  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  if (typeof target === "string") return target.includes("number");
  if (Array.isArray(target)) return target.some((field) => String(field).includes("number"));
  // Prisma does not always populate `meta.target`. `Invoice` has exactly one
  // unique column, so a P2002 on it can only be the number.
  return true;
}

/**
 * How many numbers to try before giving up.
 *
 * Each attempt is one failed insert, so this is a bound on wasted work, not a
 * correctness knob: the loop only advances when the database says a number is
 * taken, which means somebody else really did take it. Ten concurrent issuers
 * is already far beyond this business, and failing loudly after ten beats
 * spinning while an operator watches a button.
 */
export const MAX_ATTEMPTS = 10;

/**
 * Insert something numbered, letting the unique index settle collisions.
 *
 * `attempt` is given a candidate number and must either return the created row
 * or throw. A "that number is taken" throw advances to the next candidate;
 * anything else is re-thrown untouched, because a failing insert that is NOT a
 * collision must reach the caller as itself.
 *
 * `startSequence` is a hint — usually "one more than this year's count" — and
 * is allowed to be stale or plain wrong. Correctness comes from the index.
 */
export async function withNumber<T>(
  input: { year: number; startSequence: number; attempts?: number },
  attempt: (number: string) => Promise<T>,
): Promise<T> {
  const attempts = input.attempts ?? MAX_ATTEMPTS;
  // A hint below 1 is still a hint. Clamped rather than refused, so a bad count
  // (a failed read returning 0, a filter that matched nothing) costs one extra
  // attempt instead of blocking the invoice entirely.
  let sequence = Number.isInteger(input.startSequence) && input.startSequence > 0 ? input.startSequence : 1;

  const first = sequence;
  for (let tries = 0; tries < attempts; tries += 1) {
    const candidate = invoiceNumber(input.year, sequence);
    try {
      return await attempt(candidate);
    } catch (error) {
      if (!isNumberTaken(error)) throw error;
      sequence += 1;
    }
  }

  throw new InvoiceNumberError(
    `Every invoice number from ${invoiceNumber(input.year, first)} to ${invoiceNumber(input.year, sequence - 1)} is already taken. ` +
      `Either the starting hint is far behind, or something is issuing invoices faster than they can be numbered.`,
  );
}
