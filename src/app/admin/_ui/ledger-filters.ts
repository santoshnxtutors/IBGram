/**
 * Typed filter clauses, their URL encoding, and the only sanctioned way to turn
 * them into a Prisma `where`.
 *
 * Two rules hold this together:
 *
 *   1. **The URL is the state.** Every filter lives in the query string, so any
 *      list is a pasteable link and a saved view is just a stored query. There
 *      is no second source of truth in component state to drift from it.
 *   2. **Fields are allow-listed per surface.** `toPrismaWhere` will only build
 *      a clause for a key the surface declared, with an operator that field
 *      permits. The query string comes from the browser; a filter compiler that
 *      trusts it is a way to read any column of any table.
 *
 * Shared by the filter sheet, saved views, bulk "select all matching", export
 * and the report builder, so all five agree on what a filter means.
 */

import type { Capability } from "../_lib/capabilities";

export type FilterOperator =
  | "is"
  | "not"
  | "contains"
  | "startsWith"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "in"
  | "empty"
  | "notEmpty";

/** What a field can be filtered as. Drives both the UI and the compiler. */
export type FilterFieldType = "text" | "number" | "date" | "enum" | "boolean" | "relation";

export type FilterField = {
  key: string;
  label: string;
  type: FilterFieldType;
  /** For `enum`: the permitted values, which are also the only ones accepted. */
  options?: Array<{ value: string; label: string }>;
  /**
   * Dotted path into the Prisma model when the column is nested, e.g.
   * "tutor.city". Defaults to `key`. Allow-listed like everything else.
   */
  path?: string;
  /** Narrower than the type default when a field needs it. */
  operators?: readonly FilterOperator[];
  /** Marks a field whose values are personal data, for export gating. */
  pii?: boolean;
  /**
   * Whether the underlying column accepts NULL.
   *
   * Only `empty` / `notEmpty` read it, and they need it: Prisma REJECTS
   * `{ column: null }` against a NOT NULL column rather than returning no
   * rows, so compiling those operators without knowing nullability produces a
   * query that 500s at runtime. Defaults to false — the safe assumption, since
   * claiming a NOT NULL column is nullable is what breaks.
   */
  nullable?: boolean;
  /**
   * What a viewer must hold to filter or sort by this field at all — set on
   * money columns. Without it the field is left out of the sheet and the chips
   * and a clause naming it is dropped, because `?f=hourlyRate:gt:500` answers
   * "what is this tutor's rate" as surely as a Rate column would.
   */
  capability?: Capability;
};

export type FilterClause = {
  key: string;
  op: FilterOperator;
  /** Absent for `empty` / `notEmpty`; an array for `in` and `between`. */
  value?: string | string[];
};

/** Operators offered for each field type, in menu order. */
export const OPERATORS_BY_TYPE: Record<FilterFieldType, readonly FilterOperator[]> = {
  text: ["contains", "is", "not", "startsWith", "empty", "notEmpty"],
  number: ["is", "not", "gt", "gte", "lt", "lte", "between", "empty", "notEmpty"],
  date: ["is", "gt", "gte", "lt", "lte", "between", "empty", "notEmpty"],
  enum: ["is", "not", "in", "empty", "notEmpty"],
  boolean: ["is"],
  relation: ["is", "not", "in", "empty", "notEmpty"],
};

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  is: "is",
  not: "is not",
  contains: "contains",
  startsWith: "starts with",
  gt: "is after",
  gte: "is on or after",
  lt: "is before",
  lte: "is on or before",
  between: "is between",
  in: "is any of",
  empty: "is empty",
  notEmpty: "is not empty",
};

/** Operators that take no value at all. */
export const VALUELESS_OPERATORS: ReadonlySet<FilterOperator> = new Set(["empty", "notEmpty"]);
/** Operators whose value is a list. */
export const MULTI_VALUE_OPERATORS: ReadonlySet<FilterOperator> = new Set(["in", "between"]);

const ALL_OPERATORS = new Set<string>(Object.keys(OPERATOR_LABELS));

export function isFilterOperator(value: string): value is FilterOperator {
  return ALL_OPERATORS.has(value);
}

/* -------------------------------------------------------------------------- */
/* URL encoding                                                               */
/* -------------------------------------------------------------------------- */

/**
 * `~` separates clauses and `:` separates a clause's parts, so both are escaped
 * inside values along with the escape character itself.
 *
 * Chosen over JSON-in-a-query-param because a readable URL is half the point:
 * `?f=status:is:open~city:in:gurgaon|delhi` can be edited by hand and read in a
 * support ticket, which a base64 blob cannot.
 */
const CLAUSE_SEPARATOR = "~";
const PART_SEPARATOR = ":";
const LIST_SEPARATOR = "|";
export const FILTER_PARAM = "f";

function escapeValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/~/g, "\\t")
    .replace(/:/g, "\\c")
    .replace(/\|/g, "\\p");
}

function unescapeValue(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== "\\") {
      out += value[i];
      continue;
    }
    const next = value[i + 1];
    if (next === "t") out += "~";
    else if (next === "c") out += ":";
    else if (next === "p") out += "|";
    else if (next === "\\") out += "\\";
    else out += next ?? "";
    i += 1;
  }
  return out;
}

export function serialiseFilters(clauses: readonly FilterClause[]): string | null {
  if (clauses.length === 0) return null;
  const parts = clauses.map((clause) => {
    const head = `${escapeValue(clause.key)}${PART_SEPARATOR}${clause.op}`;
    if (VALUELESS_OPERATORS.has(clause.op)) return head;
    const value = Array.isArray(clause.value)
      ? clause.value.map(escapeValue).join(LIST_SEPARATOR)
      : escapeValue(String(clause.value ?? ""));
    return `${head}${PART_SEPARATOR}${value}`;
  });
  return parts.join(CLAUSE_SEPARATOR);
}

/**
 * Decode, dropping anything malformed rather than throwing.
 *
 * A hand-edited or truncated URL should degrade to fewer filters, never to an
 * error page — and never to "no filter at all" silently widening a result set
 * the caller believed was narrowed. Each clause stands or falls on its own.
 */
export function parseFilters(raw: string | string[] | undefined | null): FilterClause[] {
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (!text) return [];

  const clauses: FilterClause[] = [];
  for (const chunk of text.split(CLAUSE_SEPARATOR)) {
    if (!chunk.trim()) continue;
    // Split on unescaped separators only.
    const parts: string[] = [];
    let current = "";
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] === "\\") {
        current += chunk[i] + (chunk[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (chunk[i] === PART_SEPARATOR && parts.length < 2) {
        parts.push(current);
        current = "";
        continue;
      }
      current += chunk[i];
    }
    parts.push(current);

    const [rawKey, rawOp, rawValue] = parts;
    if (!rawKey || !rawOp) continue;
    const key = unescapeValue(rawKey);
    if (!isFilterOperator(rawOp)) continue;

    if (VALUELESS_OPERATORS.has(rawOp)) {
      clauses.push({ key, op: rawOp });
      continue;
    }
    if (rawValue === undefined || rawValue === "") continue;

    if (MULTI_VALUE_OPERATORS.has(rawOp)) {
      const values = rawValue.split(LIST_SEPARATOR).map(unescapeValue).filter(Boolean);
      if (values.length === 0) continue;
      // `between` is exactly two bounds; anything else is malformed.
      if (rawOp === "between" && values.length !== 2) continue;
      clauses.push({ key, op: rawOp, value: values });
      continue;
    }

    clauses.push({ key, op: rawOp, value: unescapeValue(rawValue) });
  }
  return clauses;
}

/**
 * The fields this viewer may use: one behind a capability they do not hold is
 * left out. Pass the result to the sheet and the chips, so the field is not
 * even named in the browser. `held` omitted means no viewer to judge, and every
 * field stands — the behaviour callers had before fields carried capabilities.
 */
export function heldFields(fields: readonly FilterField[], held?: ReadonlySet<string>): FilterField[] {
  return fields.filter((field) => !held || !field.capability || held.has(field.capability));
}

/**
 * Drops clauses naming a field the surface does not expose, an operator it
 * forbids, or — given the viewer's capabilities — a field they may not use.
 */
export function validateFilters(
  clauses: readonly FilterClause[],
  fields: readonly FilterField[],
  held?: ReadonlySet<string>,
): FilterClause[] {
  const byKey = new Map(heldFields(fields, held).map((field) => [field.key, field]));
  return clauses.filter((clause) => {
    const field = byKey.get(clause.key);
    if (!field) return false;
    const allowed = field.operators ?? OPERATORS_BY_TYPE[field.type];
    if (!allowed.includes(clause.op)) return false;
    if (field.type === "enum" && field.options) {
      const permitted = new Set(field.options.map((option) => option.value));
      const values = Array.isArray(clause.value) ? clause.value : clause.value ? [clause.value] : [];
      // `empty`/`notEmpty` carry no value and are fine; anything else must name
      // a declared option, so an arbitrary string cannot reach the database.
      if (values.length > 0 && values.some((value) => !permitted.has(value))) return false;
    }
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/* Compiling to Prisma                                                        */
/* -------------------------------------------------------------------------- */

function coerce(field: FilterField, value: string): string | number | boolean | Date | null {
  if (field.type === "number") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (field.type === "date") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (field.type === "boolean") return value === "true";
  return value;
}

/** `{ "a.b": v }` becomes `{ a: { b: v } }`, which is how Prisma nests relations. */
function nest(path: string, leaf: unknown): Record<string, unknown> {
  const segments = path.split(".");
  return segments.reduceRight<Record<string, unknown>>(
    (acc, segment, index) => (index === segments.length - 1 ? { [segment]: leaf } : { [segment]: acc }),
    {} as Record<string, unknown>,
  );
}

/**
 * Compile validated clauses into a Prisma `where`.
 *
 * Returns `{}` for no clauses — never `undefined` — so a caller cannot
 * accidentally spread nothing and widen a query it meant to narrow.
 *
 * Only fields present in `fields` are compiled, and only through their declared
 * `path`, so the query string can never name a column the surface did not
 * publish.
 */
export function toPrismaWhere(
  clauses: readonly FilterClause[],
  fields: readonly FilterField[],
): Record<string, unknown> {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const and: Array<Record<string, unknown>> = [];

  for (const clause of validateFilters(clauses, fields)) {
    const field = byKey.get(clause.key)!;
    const path = field.path ?? field.key;
    const single = Array.isArray(clause.value) ? clause.value[0] : clause.value;
    let leaf: unknown;

    switch (clause.op) {
      case "is":
        leaf = coerce(field, String(single ?? ""));
        break;
      case "not":
        leaf = { not: coerce(field, String(single ?? "")) };
        break;
      case "contains":
        leaf = { contains: String(single ?? ""), mode: "insensitive" };
        break;
      case "startsWith":
        leaf = { startsWith: String(single ?? ""), mode: "insensitive" };
        break;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        const bound = coerce(field, String(single ?? ""));
        if (bound === null) continue;
        leaf = { [clause.op]: bound };
        break;
      }
      case "between": {
        const values = Array.isArray(clause.value) ? clause.value : [];
        const low = coerce(field, values[0] ?? "");
        const high = coerce(field, values[1] ?? "");
        if (low === null || high === null) continue;
        leaf = { gte: low, lte: high };
        break;
      }
      case "in": {
        const values = (Array.isArray(clause.value) ? clause.value : [clause.value ?? ""])
          .map((value) => coerce(field, String(value)))
          .filter((value) => value !== null);
        if (values.length === 0) continue;
        leaf = { in: values };
        break;
      }
      /**
       * `empty` / `notEmpty` are the two operators that cannot be expressed as
       * a single leaf, and getting them wrong is invisible to TypeScript
       * because this function returns Record<string, unknown>.
       *
       * What was here before — `{ in: [null, ""] }` and `{ notIn: [null, ""] }` —
       * is rejected by Prisma on EVERY column:
       *   Argument notIn: Invalid value provided. Expected
       *   ListStringFieldRefInput or Null, provided (Null, String).
       * and the non-text branch, `{ column: null }`, is rejected on every
       * NOT NULL column. So `/admin/leads?f=name:empty` returned a 500.
       *
       * A text column is "empty" when it is NULL **or** the empty string, which
       * is a disjunction, not a leaf — hence the branches are pushed whole and
       * `continue`, bypassing the single-leaf `nest()` below.
       */
      case "empty": {
        if (field.type === "text") {
          const branches: Array<Record<string, unknown>> = [nest(path, "")];
          if (field.nullable) branches.push(nest(path, null));
          and.push(branches.length === 1 ? branches[0]! : { OR: branches });
          continue;
        }
        /**
         * A non-text NOT NULL column can never be empty, so the honest answer
         * is no rows. Dropping the clause would silently WIDEN the result set
         * — behind "select all matching" that is a bulk write over rows nobody
         * saw — so an unsatisfiable condition is compiled instead.
         *
         * `{ in: [] }` and not `{ AND: [], NOT: {} }`: the latter reads as
         * unsatisfiable and is not. Prisma treats `NOT: {}` as a no-op, so
         * `createdAt:empty` returned EVERY row rather than none, which is the
         * widening this branch exists to prevent. Measured against the live
         * database, where `{ AND: [], NOT: {} }` matched all 5 student rows and
         * `{ in: [] }` matched 0 — including when nested inside the outer AND,
         * which is where `{ OR: [] }` also fails.
         *
         * Valid for every type this branch can see: boolean is the one Prisma
         * refuses `in` on, and `OPERATORS_BY_TYPE.boolean` never offers
         * `empty`, so it cannot arrive here.
         */
        if (!field.nullable) {
          and.push(nest(path, { in: [] }));
          continue;
        }
        and.push(nest(path, null));
        continue;
      }
      case "notEmpty": {
        if (field.type === "text") {
          const branches: Array<Record<string, unknown>> = [nest(path, { not: "" })];
          if (field.nullable) branches.push(nest(path, { not: null }));
          and.push(branches.length === 1 ? branches[0]! : { AND: branches });
          continue;
        }
        // A non-text NOT NULL column is always non-empty, so the clause adds
        // nothing and is dropped rather than compiled into an invalid query.
        if (!field.nullable) continue;
        and.push(nest(path, { not: null }));
        continue;
      }
      default:
        continue;
    }

    and.push(nest(path, leaf));
  }

  // AND rather than a merged object: two clauses on the same field (a date
  // range built as gte + lte, say) would otherwise overwrite each other and
  // silently drop half the filter.
  return and.length === 0 ? {} : { AND: and };
}

/** True when any applied clause touches a field marked as personal data. */
export function filtersTouchPii(
  clauses: readonly FilterClause[],
  fields: readonly FilterField[],
): boolean {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return clauses.some((clause) => byKey.get(clause.key)?.pii === true);
}

/** Human-readable summary for the filter chip row and bulk previews. */
export function describeFilters(
  clauses: readonly FilterClause[],
  fields: readonly FilterField[],
): string[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return clauses.map((clause) => {
    const field = byKey.get(clause.key);
    const label = field?.label ?? clause.key;
    const op = OPERATOR_LABELS[clause.op];
    if (VALUELESS_OPERATORS.has(clause.op)) return `${label} ${op}`;
    const values = Array.isArray(clause.value) ? clause.value : [clause.value ?? ""];
    const pretty = values.map((value) => {
      const option = field?.options?.find((candidate) => candidate.value === value);
      return option?.label ?? value;
    });
    const joined = clause.op === "between" ? pretty.join(" and ") : pretty.join(", ");
    return `${label} ${op} ${joined}`;
  });
}
