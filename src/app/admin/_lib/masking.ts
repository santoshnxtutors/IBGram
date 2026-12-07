/**
 * PII masking.
 *
 * Contact details render masked by default everywhere in the console; seeing a
 * real number takes `pii.reveal`, a written reason, and leaves a RevealLog row.
 *
 * Pure functions with no imports, so they are usable in a client component and
 * exhaustively unit-testable. The rule throughout: **never leak more than the
 * last few characters**, and never fail — a malformed value masks to something
 * safe rather than throwing inside a table cell.
 */

/** `+91 98765 43210` → `+91 ••••• ••210`. Keeps the dial code and last 3. */
export function maskPhone(value: string | null | undefined): string {
  if (!value) return "—";
  const raw = String(value).trim();
  if (!raw) return "—";

  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return "•".repeat(Math.max(raw.length, 3));

  const keep = digits.slice(-3);
  const dial = raw.startsWith("+") ? `+${digits.slice(0, Math.max(0, digits.length - 10))} ` : "";
  const hiddenCount = Math.max(1, digits.length - keep.length - (dial ? dial.replace(/\D/g, "").length : 0));
  return `${dial}${"•".repeat(Math.min(hiddenCount, 8))}${keep}`;
}

/** `priya.menon@gmail.com` → `p••••@gmail.com`. Domain stays for triage. */
export function maskEmail(value: string | null | undefined): string {
  if (!value) return "—";
  const raw = String(value).trim();
  if (!raw) return "—";

  const at = raw.lastIndexOf("@");
  if (at <= 0) {
    // Not an address; mask everything but the first character.
    return raw.length <= 1 ? "•" : `${raw[0]}${"•".repeat(Math.min(raw.length - 1, 6))}`;
  }

  const local = raw.slice(0, at);
  const domain = raw.slice(at);
  const head = local[0] ?? "";
  return `${head}${"•".repeat(Math.min(Math.max(local.length - 1, 1), 6))}${domain}`;
}

/** A person's name, keeping the first name so a row is still identifiable. */
export function maskName(value: string | null | undefined): string {
  if (!value) return "—";
  const parts = String(value).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  const [first, ...rest] = parts;
  if (rest.length === 0) return first!;
  return `${first} ${rest.map((part) => `${part[0]}.`).join(" ")}`;
}

/** Any free-form identifier (order id, bank reference, document number). */
export function maskRef(value: string | null | undefined, keep = 4): string {
  if (!value) return "—";
  const raw = String(value).trim();
  if (raw.length <= keep) return "•".repeat(raw.length || 3);
  return `${"•".repeat(Math.min(raw.length - keep, 8))}${raw.slice(-keep)}`;
}

export type PiiField = "phone" | "email" | "name" | "ref";

/**
 * Mask or pass through based on whether this viewer has revealed the field.
 * Centralised so a component never decides for itself whether to show PII.
 */
export function maskField(
  kind: PiiField,
  value: string | null | undefined,
  revealed = false,
): string {
  if (revealed) return value?.trim() || "—";
  switch (kind) {
    case "phone":
      return maskPhone(value);
    case "email":
      return maskEmail(value);
    case "name":
      return maskName(value);
    case "ref":
      return maskRef(value);
  }
}

/**
 * Mask a whole record for logging or export.
 *
 * Matches on field NAME, because an export builder assembles rows dynamically
 * and cannot be trusted to remember which columns are sensitive.
 */
/**
 * Field-name matching, on a NORMALISED key.
 *
 * The first version anchored on `_` boundaries (`(^|_)(email)($|_)`), which
 * never matched Prisma's camelCase columns — `customerEmail` and `customerPhone`
 * sailed straight through `maskRecord` with real values. Normalising to
 * lowercase letters first makes `customerEmail`, `customer_email` and
 * `CustomerEMail` all match the same rule.
 *
 * Over-masking is the safe direction here, so these are deliberately broad; the
 * NAME_EXCLUDE list only carves out identifiers that are plainly not people.
 */
function normaliseKey(key: string): string {
  return key.replace(/[^a-zA-Z]/g, "").toLowerCase();
}

const PHONE_KEYS = /(phone|mobile|whatsapp|contactnumber|msisdn)/;
const EMAIL_KEYS = /(email|mailaddress)/;
const NAME_KEYS = /name/;
/** Things that end in "name" but are not a person. */
const NAME_EXCLUDE = /(filename|hostname|tablename|fieldname|columnname|classname|username|slugname|eventname|rulename|teamname|cityname|sitename|appname|brandname|tagname|keyname|pathname|domainname)/;
const SECRET_KEYS = /(password|secret|token|apikey|authorization|cookie|hash|salt|privatekey|credential)/;

/** A JSON object, as opposed to a Date, an array or null — all of which `typeof` also calls "object". */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

export function maskRecord<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const norm = normaliseKey(key);
    if (SECRET_KEYS.test(norm)) {
      out[key] = "[redacted]";
      continue;
    }
    /**
     * Nested values are masked too, not passed through.
     *
     * Export rows are flat, so this changes nothing there. An audit row's
     * `metadata` is not: a `{ before: { email } }` shape would otherwise print
     * the address in full on a page `logs.view` alone can read — a lower bar
     * than `pii.reveal`, which is the whole reason masking exists.
     */
    if (Array.isArray(value)) {
      out[key] = value.map((entry) => (isPlainObject(entry) ? maskRecord(entry) : entry));
      continue;
    }
    if (isPlainObject(value)) {
      out[key] = maskRecord(value);
      continue;
    }
    if (typeof value !== "string") {
      out[key] = value;
      continue;
    }
    if (EMAIL_KEYS.test(norm)) out[key] = maskEmail(value);
    else if (PHONE_KEYS.test(norm)) out[key] = maskPhone(value);
    else if (NAME_KEYS.test(norm) && !NAME_EXCLUDE.test(norm)) out[key] = maskName(value);
    else out[key] = value;
  }
  return out;
}

/** True when a set of column names would export personal data. */
export function containsPii(columns: readonly string[]): boolean {
  return columns.some((column) => {
    const norm = normaliseKey(column);
    return EMAIL_KEYS.test(norm) || PHONE_KEYS.test(norm) || (NAME_KEYS.test(norm) && !NAME_EXCLUDE.test(norm));
  });
}
