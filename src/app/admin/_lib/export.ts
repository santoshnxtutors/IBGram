import "server-only";

import { prisma } from "@/lib/db";
import { getStaffContext, requireConfirmed } from "./access";
import { EXPORT_APPROVAL_THRESHOLD, exportNeedsApproval, mutateAs, recordExport } from "./audit";
import type { Capability } from "./capabilities";
import { containsPii as columnNamesSuggestPii, maskField, maskRecord, type PiiField } from "./masking";
import { moneyCapabilityFor } from "./money-fields";
import { NO_ROWS, type ScopedSurface, scopeWhere, withScope } from "./scope";
import {
  type FilterClause,
  type FilterField,
  describeFilters,
  filtersTouchPii,
  parseFilters,
  toPrismaWhere,
  validateFilters,
} from "../_ui/ledger-filters";

/**
 * Data leaving the building.
 *
 * Three properties this file exists to guarantee, none of them visible from the
 * UI:
 *
 *   1. **The caller never decides whether approval is needed.** Row count and
 *      PII are recomputed server-side from the surface and the filters. A
 *      client that posts `rowCount: 1, containsPii: false` gets the real
 *      numbers, because the gate is the whole point of the feature.
 *   2. **A CSV is not a program.** Spreadsheets execute a cell beginning `=`,
 *      `+`, `-` or `@`, so a lead who types `=HYPERLINK(...)` into the contact
 *      form owns the machine of whoever opens the export. Every string cell is
 *      neutralised.
 *   3. **Approval does not release data.** Approving flips a status.
 *      `fulfilExportRequest` is the only thing that writes an ExportLog row,
 *      it claims the request with a conditional update, and it refuses a lapsed
 *      approval.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

export type ExportFormat = "csv" | "xlsx";

export type ExportColumn = {
  key: string;
  label?: string;
  /** Declares the kind of personal data this column holds, for masking. */
  pii?: PiiField;
};

/** A plain string is accepted wherever a column is, so callers need no wrapper. */
export type ExportColumnInput = string | ExportColumn;

export type ExportRow = Record<string, unknown>;

/** Approval lapses after a week, so a stale one cannot be redeemed later. */
export const EXPORT_REQUEST_TTL_DAYS = 7;

/**
 * ponytail: a hard row ceiling, because the body is assembled in memory before
 * it is sent. Stream in chunks if a surface ever genuinely needs more.
 */
export const MAX_EXPORT_ROWS = 50_000;

export { EXPORT_APPROVAL_THRESHOLD, exportNeedsApproval };

/* -------------------------------------------------------------------------- */
/* Surfaces                                                                   */
/* -------------------------------------------------------------------------- */

type ExportSurface = {
  label: string;
  /**
   * The Prisma delegate name. A fixed string from this map and never from a
   * request: `prisma[table][column]` driven by user input is how an export
   * button becomes an arbitrary read of the database.
   */
  model: string;
  fields: readonly FilterField[];
  /** The allow-list AND the default order. Nothing outside it can be exported. */
  columns: readonly ExportColumn[];
  orderBy: Record<string, "asc" | "desc">;
  /**
   * Always applied, on top of whatever the caller filtered by. This is where a
   * soft delete lives: the console never shows an archived tutor, so an export
   * must not hand one out either.
   */
  baseWhere?: Record<string, unknown>;
  /** Which territory rule narrows it for a scoped staff member (`scope.ts`). */
  territory: ScopedSurface;
  /**
   * Needed, on top of `data.export`, to export this surface at all. Payments
   * are money from end to end: a payments file without its amounts is not one.
   */
  capability?: Capability;
};

const LEAD_STATUS = ["new", "reviewing", "contacted", "closed", "spam"] as const;
const TUTOR_STATUS = ["draft", "active", "paused", "archived"] as const;
const PAYMENT_STATUS = ["pending", "paid", "failed"] as const;
const DEMO_STATUS = ["new", "contacted", "scheduled", "completed", "cancelled"] as const;

const asOptions = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }));

export const EXPORT_SURFACES: Record<string, ExportSurface> = {
  leads: {
    label: "Leads",
    model: "contactLead",
    territory: "leads",
    orderBy: { createdAt: "desc" },
    fields: [
      { key: "status", label: "Status", type: "enum", options: asOptions(LEAD_STATUS) },
      { key: "inquiryType", label: "Enquiry type", type: "text", nullable: true },
      { key: "sourcePage", label: "Source page", type: "text", nullable: true },
      { key: "name", label: "Name", type: "text", pii: true },
      { key: "email", label: "Email", type: "text", pii: true },
      { key: "phone", label: "Phone", type: "text", pii: true, nullable: true },
      { key: "createdAt", label: "Received", type: "date" },
    ],
    columns: [
      { key: "id", label: "ID" },
      { key: "name", label: "Name", pii: "name" },
      { key: "email", label: "Email", pii: "email" },
      { key: "phone", label: "Phone", pii: "phone" },
      { key: "inquiryType", label: "Enquiry type" },
      { key: "status", label: "Status" },
      { key: "sourcePage", label: "Source page" },
      { key: "message", label: "Message" },
      { key: "createdAt", label: "Received" },
    ],
  },

  tutors: {
    label: "Tutors",
    model: "tutor",
    territory: "tutors",
    orderBy: { createdAt: "desc" },
    baseWhere: { deletedAt: null },
    fields: [
      { key: "status", label: "Status", type: "enum", options: asOptions(TUTOR_STATUS) },
      { key: "verified", label: "Verified", type: "boolean" },
      { key: "approved", label: "Approved", type: "boolean" },
      { key: "currency", label: "Currency", type: "text" },
      { key: "experienceYears", label: "Years of experience", type: "number", nullable: true },
      { key: "rating", label: "Rating", type: "number", nullable: true },
      { key: "displayName", label: "Name", type: "text", pii: true },
      { key: "email", label: "Email", type: "text", pii: true, nullable: true },
      { key: "createdAt", label: "Joined", type: "date" },
    ],
    columns: [
      { key: "id", label: "ID" },
      { key: "slug", label: "Slug" },
      { key: "displayName", label: "Name", pii: "name" },
      { key: "email", label: "Email", pii: "email" },
      { key: "phone", label: "Phone", pii: "phone" },
      { key: "status", label: "Status" },
      { key: "verified", label: "Verified" },
      { key: "approved", label: "Approved" },
      { key: "experienceYears", label: "Years of experience" },
      { key: "rating", label: "Rating" },
      { key: "reviewCount", label: "Reviews" },
      { key: "hourlyRate", label: "Hourly rate" },
      { key: "currency", label: "Currency" },
      { key: "createdAt", label: "Joined" },
    ],
  },

  payments: {
    label: "Payments",
    model: "payment",
    territory: "payments",
    capability: "money.view",
    orderBy: { createdAt: "desc" },
    fields: [
      { key: "status", label: "Status", type: "enum", options: asOptions(PAYMENT_STATUS) },
      { key: "currency", label: "Currency", type: "text" },
      { key: "amount", label: "Amount", type: "number" },
      { key: "orderId", label: "Order", type: "text" },
      { key: "customerEmail", label: "Customer email", type: "text", pii: true },
      { key: "customerName", label: "Customer", type: "text", pii: true },
      { key: "tutorName", label: "Tutor", type: "text", nullable: true },
      { key: "paidAt", label: "Paid", type: "date", nullable: true },
      { key: "createdAt", label: "Created", type: "date" },
    ],
    columns: [
      { key: "id", label: "ID" },
      { key: "orderId", label: "Order / invoice" },
      { key: "status", label: "Status" },
      { key: "amount", label: "Amount" },
      { key: "currency", label: "Currency" },
      { key: "customerName", label: "Customer", pii: "name" },
      { key: "customerEmail", label: "Customer email", pii: "email" },
      { key: "customerPhone", label: "Customer phone", pii: "phone" },
      { key: "tutorName", label: "Tutor" },
      { key: "paymentMethod", label: "Method" },
      { key: "gatewayPaymentId", label: "Gateway payment", pii: "ref" },
      { key: "bankReference", label: "Bank reference", pii: "ref" },
      { key: "paidAt", label: "Paid" },
      { key: "createdAt", label: "Created" },
    ],
  },

  demos: {
    label: "Demo requests",
    model: "demoRequest",
    territory: "demos",
    orderBy: { preferredAt: "desc" },
    fields: [
      { key: "status", label: "Status", type: "enum", options: asOptions(DEMO_STATUS) },
      { key: "subject", label: "Subject", type: "text" },
      { key: "preferredAt", label: "Preferred time", type: "date" },
      { key: "createdAt", label: "Requested", type: "date" },
    ],
    columns: [
      { key: "id", label: "ID" },
      { key: "studentId", label: "Student" },
      { key: "tutorId", label: "Tutor" },
      { key: "subject", label: "Subject" },
      { key: "status", label: "Status" },
      { key: "preferredAt", label: "Preferred time" },
      { key: "notes", label: "Notes" },
      { key: "createdAt", label: "Requested" },
    ],
  },
};

/**
 * `Object.hasOwn`, not a plain lookup: `EXPORT_SURFACES["__proto__"]` returns
 * Object.prototype, which is truthy, so the crafted name would get past a
 * `if (!EXPORT_SURFACES[name])` check and into the delegate lookup.
 */
function surfaceOf(surface: string): ExportSurface | null {
  if (!Object.hasOwn(EXPORT_SURFACES, surface)) return null;
  return EXPORT_SURFACES[surface] ?? null;
}

type Viewer = { capabilities: ReadonlySet<Capability> } | null;

/**
 * The surface as this viewer may export it, or null when they may not export
 * it at all.
 *
 * A money column — a tutor's hourly rate — is not in the allow-list for someone
 * without the capability `money-fields.ts` names for it, so asking for it
 * selects nothing, and filtering on it cannot be used to guess it either. Read
 * through `moneyCapabilityFor` rather than flagged here by hand, so a money
 * column added to a surface later is gated without anyone remembering to.
 */
function surfaceFor(surface: string, viewer: Viewer): ExportSurface | null {
  const resolved = surfaceOf(surface);
  if (!resolved) return null;
  const held = viewer?.capabilities ?? new Set<Capability>();
  if (resolved.capability && !held.has(resolved.capability)) return null;

  const model = resolved.model[0]!.toUpperCase() + resolved.model.slice(1);
  const visible = (key: string) => {
    const needs = moneyCapabilityFor(key, model);
    return needs === null || held.has(needs);
  };
  return {
    ...resolved,
    columns: resolved.columns.filter((column) => visible(column.key)),
    fields: resolved.fields.filter((field) => visible(field.key)),
  };
}

/** Whether this viewer may export `surface` at all. A no answers 404, like an unknown one. */
export function mayExport(surface: string, viewer: Viewer): boolean {
  return surfaceFor(surface, viewer) !== null;
}

/** The columns a caller asked for, narrowed to the ones the surface publishes. */
function resolveColumns(surface: ExportSurface, requested?: readonly string[] | null): ExportColumn[] {
  if (!requested || requested.length === 0) return [...surface.columns];
  const byKey = new Map(surface.columns.map((column) => [column.key, column]));
  const picked = requested.map((key) => byKey.get(key)).filter((column): column is ExportColumn => Boolean(column));
  return picked.length > 0 ? picked : [...surface.columns];
}

function normaliseColumns(columns: readonly ExportColumnInput[]): ExportColumn[] {
  return columns.map((column) => (typeof column === "string" ? { key: column } : column));
}

/* -------------------------------------------------------------------------- */
/* Formatting                                                                 */
/* -------------------------------------------------------------------------- */

function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") {
    // A Prisma Decimal, which must render as "1200.50" and not "[object Object]".
    const own = (value as { toString?: () => string }).toString;
    if (typeof own === "function" && own !== Object.prototype.toString) return own.call(value);
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return "";
    }
  }
  return String(value);
}

/**
 * Leading characters a spreadsheet reads as the start of an expression. Tab and
 * CR are in the set because Excel strips them before parsing, so `\t=cmd()`
 * becomes `=cmd()`.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/**
 * Neutralise a cell that a spreadsheet would execute.
 *
 * Only applied to values that arrived as strings. A real number is formatted by
 * us and cannot carry a formula, so `-50` stays numeric in the sheet instead of
 * becoming the text `'-50` — which would break every amount column.
 */
function neutralise(value: unknown, text: string): string {
  if (typeof value !== "string") return text;
  return FORMULA_LEAD.test(text) ? `'${text}` : text;
}

function csvField(value: unknown): string {
  const safe = neutralise(value, toText(value));
  // RFC 4180: quote when the field holds a delimiter, a quote or a line break,
  // and double any quote inside.
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV. CRLF endings, quoted where required, formula-safe. */
export function toCsv(rows: readonly ExportRow[], columns: readonly ExportColumnInput[]): string {
  const cols = normaliseColumns(columns);
  const lines: string[] = [cols.map((column) => csvField(column.label ?? column.key)).join(",")];
  for (const row of rows) {
    lines.push(cols.map((column) => csvField(row[column.key])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Characters XML 1.0 forbids outright; dropped rather than left to break the file. */
const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function xmlText(value: string): string {
  return value
    .replace(XML_FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function xmlCell(value: unknown, style?: string): string {
  const attr = style ? ` ss:StyleID="${style}"` : "";
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<Cell${attr}><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  if (typeof value === "bigint") {
    return `<Cell${attr}><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // SpreadsheetML wants a local-looking ISO stamp with no zone suffix.
    return `<Cell${attr}><Data ss:Type="DateTime">${value.toISOString().replace(/Z$/, "")}</Data></Cell>`;
  }
  // No formula neutralising here, deliberately: ss:Type="String" tells Excel
  // the cell is text, and a formula would have to arrive as an ss:Formula
  // attribute, which this writer never emits. Prefixing an apostrophe would
  // only put a visible stray quote in front of legitimate values.
  return `<Cell${attr}><Data ss:Type="String">${xmlText(toText(value))}</Data></Cell>`;
}

/** Excel refuses `[ ] : * ? / \` and anything over 31 characters in a tab name. */
function sheetName(label: string): string {
  const cleaned = label.replace(/[[\]:*?/\\]/g, " ").trim();
  return (cleaned || "Export").slice(0, 31);
}

/**
 * A SpreadsheetML 2003 workbook.
 *
 * No xlsx writer is in `dependencies` and adding one for this is not worth a
 * supply-chain entry, so this emits the XML workbook format Excel has opened
 * natively since 2003. It is served as `.xls`; LibreOffice and Google Sheets
 * read it too.
 */
export function toXlsx(
  rows: readonly ExportRow[],
  columns: readonly ExportColumnInput[],
  label = "Export",
): string {
  const cols = normaliseColumns(columns);
  const header = cols.map((column) => xmlCell(column.label ?? column.key, "head")).join("");
  const body = rows
    .map((row) => `<Row>${cols.map((column) => xmlCell(row[column.key])).join("")}</Row>`)
    .join("");

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\r\n' +
    '<?mso-application progid="Excel.Sheet"?>\r\n' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"' +
    ' xmlns:o="urn:schemas-microsoft-com:office:office"' +
    ' xmlns:x="urn:schemas-microsoft-com:office:excel"' +
    ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    '<Styles><Style ss:ID="head"><Font ss:Bold="1"/></Style></Styles>' +
    `<Worksheet ss:Name="${xmlText(sheetName(label))}"><Table>` +
    `<Row>${header}</Row>${body}` +
    "</Table></Worksheet></Workbook>"
  );
}

/**
 * A filename that cannot break the Content-Disposition header.
 *
 * The slug is reduced to `[a-z0-9-]`, so there is no quote, semicolon, CR or LF
 * left to inject a second header field with.
 */
export function exportFilename(surface: string, format: ExportFormat, now: Date = new Date()): string {
  const slug = surface.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "export";
  const stamp = now.toISOString().slice(0, 10);
  return `${slug}-${stamp}.${format === "csv" ? "csv" : "xls"}`;
}

export type BuiltExport = { body: string; contentType: string; filename: string };

/**
 * Turn rows into a downloadable body.
 *
 * `maskPii` is the caller's `pii.reveal` answer, not a preference: approval
 * signs off on the volume, the capability signs off on seeing real contact
 * details, and they are separate decisions.
 */
export function buildExport(input: {
  surface: string;
  columns: readonly ExportColumnInput[];
  rows: readonly ExportRow[];
  format: ExportFormat;
  maskPii: boolean;
  now?: Date;
}): BuiltExport {
  const cols = normaliseColumns(input.columns);
  const rows = input.maskPii ? input.rows.map((row) => maskRow(row, cols)) : input.rows;
  const filename = exportFilename(input.surface, input.format, input.now);

  if (input.format === "xlsx") {
    return {
      body: toXlsx(rows, cols, surfaceOf(input.surface)?.label ?? input.surface),
      contentType: "application/vnd.ms-excel; charset=utf-8",
      filename,
    };
  }

  // A BOM, because Excel otherwise reads a UTF-8 CSV as the system codepage and
  // every Devanagari or accented name in it arrives as mojibake. Added here and
  // not in `toCsv`, which stays a pure RFC 4180 writer.
  return {
    body: `﻿${toCsv(rows, cols)}`,
    contentType: "text/csv; charset=utf-8",
    filename,
  };
}

function maskRow(row: ExportRow, columns: readonly ExportColumn[]): ExportRow {
  // maskRecord matches on field NAME, which catches `customerEmail` but not a
  // column like `bankReference`; the declared `pii` kind is applied afterwards
  // so an explicit declaration always wins over the name heuristic.
  const masked = maskRecord(row);
  for (const column of columns) {
    if (!column.pii) continue;
    masked[column.key] = maskField(column.pii, toText(row[column.key]));
  }
  return masked;
}

/* -------------------------------------------------------------------------- */
/* Reading rows                                                               */
/* -------------------------------------------------------------------------- */

type Delegate = {
  count: (args: { where: Record<string, unknown> }) => Promise<number>;
  findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
};

function delegateFor(surface: ExportSurface): Delegate {
  const client = prisma as unknown as Record<string, Delegate | undefined>;
  const delegate = client[surface.model];
  if (!delegate) throw new Error(`No Prisma delegate named "${surface.model}".`);
  return delegate;
}

function clausesOf(filters: readonly FilterClause[] | string | null | undefined): FilterClause[] {
  if (!filters) return [];
  return typeof filters === "string" ? parseFilters(filters) : [...filters];
}

/**
 * The one place a `where` is built, so the surface's own always-on conditions
 * cannot be forgotten by a second caller. `toPrismaWhere` only ever returns an
 * `AND` key, so the spread can never clobber a `baseWhere` field.
 *
 * The exporter's territory is read here too, from the request's staff context,
 * so every count, file and approval request covers only rows they may see. No
 * context at all exports nothing.
 */
function whereFor(
  surface: ExportSurface,
  clauses: readonly FilterClause[],
  ctx: Awaited<ReturnType<typeof getStaffContext>>,
): Record<string, unknown> {
  const compiled = toPrismaWhere(clauses, surface.fields);
  const base = surface.baseWhere ? { ...surface.baseWhere, ...compiled } : compiled;
  return withScope(base, ctx ? scopeWhere(ctx, surface.territory) : NO_ROWS);
}

/** How many rows this export would contain. The caller's claim is never used. */
export async function countExportRows(
  surface: string,
  filters?: readonly FilterClause[] | string | null,
): Promise<number> {
  const ctx = await getStaffContext();
  const resolved = surfaceFor(surface, ctx);
  if (!resolved) return 0;
  const clauses = validateFilters(clausesOf(filters), resolved.fields, ctx?.capabilities);
  return delegateFor(resolved).count({ where: whereFor(resolved, clauses, ctx) });
}

export async function fetchExportRows(input: {
  surface: string;
  filters?: readonly FilterClause[] | string | null;
  columns?: readonly string[] | null;
  limit?: number;
}): Promise<{ rows: ExportRow[]; columns: ExportColumn[]; truncated: boolean }> {
  const ctx = await getStaffContext();
  const resolved = surfaceFor(input.surface, ctx);
  if (!resolved) return { rows: [], columns: [], truncated: false };

  const columns = resolveColumns(resolved, input.columns);
  const clauses = validateFilters(clausesOf(input.filters), resolved.fields, ctx?.capabilities);
  const take = Math.max(0, Math.min(input.limit ?? MAX_EXPORT_ROWS, MAX_EXPORT_ROWS));

  const rows = await delegateFor(resolved).findMany({
    where: whereFor(resolved, clauses, ctx),
    // Built from the allow-list, so a crafted column name selects nothing.
    select: Object.fromEntries(columns.map((column) => [column.key, true])),
    orderBy: resolved.orderBy,
    // One extra row, purely to know whether the ceiling cut the export short.
    take: take + 1,
  });

  // `take > 0` keeps a legitimately empty export from reporting itself as cut
  // short — with take 0 the probe row is the only row fetched.
  return { rows: rows.slice(0, take), columns, truncated: take > 0 && rows.length > take };
}

/** Whether an export of these columns and filters touches personal data. */
export function exportTouchesPii(
  surface: string,
  columns: readonly ExportColumn[],
  filters: readonly FilterClause[],
): boolean {
  const resolved = surfaceOf(surface);
  return (
    columns.some((column) => Boolean(column.pii)) ||
    columnNamesSuggestPii(columns.map((column) => column.key)) ||
    (resolved ? filtersTouchPii(filters, resolved.fields) : false)
  );
}

/* -------------------------------------------------------------------------- */
/* Requesting                                                                 */
/* -------------------------------------------------------------------------- */

export type RequestExportInput = {
  surface: string;
  filters?: readonly FilterClause[] | string | null;
  columns?: readonly string[] | null;
  /** The caller's own estimate. Recorded for comparison, never acted on. */
  rowCount?: number;
  containsPii?: boolean;
  format?: ExportFormat;
  reason: string;
};

export type RequestExportResult =
  | { ok: true; immediate: true; rowCount: number; containsPii: boolean }
  | { ok: true; immediate: false; requestId: string; rowCount: number; containsPii: boolean }
  | { ok: false; error: string };

/**
 * Ask for an export.
 *
 * Small and impersonal: run it now. Large or personal: a request row an owner
 * or lead has to decide on. The decision is made from the server's own count,
 * so a client cannot talk its way under the threshold.
 */
export async function requestExport(
  input: RequestExportInput,
  now: Date = new Date(),
): Promise<RequestExportResult> {
  if (!surfaceOf(input.surface)) return { ok: false, error: "That export surface does not exist." };

  const ctx = await requireConfirmed("data.export", input.reason);
  // The same words as a surface that does not exist: a refusal naming money
  // would confirm there is something there to refuse.
  const resolved = surfaceFor(input.surface, ctx);
  if (!resolved) return { ok: false, error: "That export surface does not exist." };
  const format: ExportFormat = input.format === "xlsx" ? "xlsx" : "csv";
  const columns = resolveColumns(resolved, input.columns);
  const clauses = validateFilters(clausesOf(input.filters), resolved.fields, ctx.capabilities);

  const rowCount = await countExportRows(input.surface, clauses);
  const containsPii = exportTouchesPii(input.surface, columns, clauses);

  if (!exportNeedsApproval(rowCount, containsPii)) {
    return { ok: true, immediate: true, rowCount, containsPii };
  }

  // ExportRequest.staffId carries a foreign key to StaffMember, and the
  // cutover owner signs in with an `env:` id that has no row. Refusing with an
  // explanation beats a Prisma constraint error the person cannot act on.
  if (ctx.staffId.startsWith("env:")) {
    return {
      ok: false,
      error:
        "This export needs sign-off, which has to be attributed to a staff record. Your sign-in does not have one yet — add yourself under Access, then try again.",
    };
  }

  const expiresAt = new Date(now.getTime() + EXPORT_REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000);
  const created = await mutateAs(ctx, {
    action: "export.request",
    entityType: "ExportRequest",
    reason: input.reason,
    metadata: {
      surface: input.surface,
      rowCount,
      containsPii,
      format,
      filters: describeFilters(clauses, resolved.fields),
      // Kept so a wildly wrong client estimate is visible in the trail.
      claimedRowCount: input.rowCount ?? null,
    },
    run: (tx) =>
      tx.exportRequest.create({
        data: {
          staffId: ctx.staffId,
          surface: input.surface,
          filters: clauses as never,
          columns: columns.map((column) => column.key) as never,
          rowCount,
          containsPii,
          format,
          reason: input.reason.trim(),
          status: "pending",
          expiresAt,
        },
        select: { id: true },
      }),
  });

  return { ok: true, immediate: false, requestId: created.id, rowCount, containsPii };
}

/* -------------------------------------------------------------------------- */
/* Deciding                                                                   */
/* -------------------------------------------------------------------------- */

export type DecideExportInput = {
  id: string;
  approve: boolean;
  note?: string;
  reason: string;
};

export type DecideExportResult = { ok: true; status: "approved" | "denied" } | { ok: false; error: string };

/**
 * Approve or deny a pending request.
 *
 * Approving releases nothing — it flips a status. The data moves only when
 * `fulfilExportRequest` claims the row, which is a separate, separately logged
 * step.
 */
export async function decideExportRequest(input: DecideExportInput): Promise<DecideExportResult> {
  const ctx = await requireConfirmed("data.export", input.reason);
  if (ctx.level !== "owner" && ctx.level !== "lead") {
    return { ok: false, error: "Only an owner or a lead can decide an export request." };
  }

  const request = await prisma.exportRequest.findUnique({
    where: { id: input.id },
    select: { id: true, staffId: true, status: true, surface: true, rowCount: true, containsPii: true },
  });
  if (!request) return { ok: false, error: "That request no longer exists." };
  if (request.status !== "pending") {
    return { ok: false, error: `That request is already ${request.status}.` };
  }

  // A lead may not sign off on their own export: a second pair of eyes is the
  // only thing the approval step adds. An owner may, because an owner can grant
  // themselves any capability anyway and refusing would just deadlock a
  // single-owner account.
  if (request.staffId === ctx.staffId && ctx.level !== "owner") {
    return { ok: false, error: "Someone else has to approve your own export request." };
  }

  const status = input.approve ? "approved" : "denied";
  const decided = await mutateAs(ctx, {
    action: input.approve ? "export.approve" : "export.deny",
    entityType: "ExportRequest",
    entityId: request.id,
    reason: input.reason,
    before: { status: request.status },
    after: { status },
    metadata: {
      surface: request.surface,
      rowCount: request.rowCount,
      containsPii: request.containsPii,
      note: input.note?.trim() || null,
    },
    run: (tx) =>
      // Conditional update, so two approvers clicking at once cannot both win.
      tx.exportRequest.updateMany({
        where: { id: request.id, status: "pending" },
        data: {
          status,
          decidedById: ctx.staffId,
          decidedAt: new Date(),
          decisionNote: input.note?.trim() || null,
        },
      }),
  });

  if (decided.count !== 1) return { ok: false, error: "Someone else decided that request first." };
  return { ok: true, status };
}

/* -------------------------------------------------------------------------- */
/* Fulfilling                                                                 */
/* -------------------------------------------------------------------------- */

export type FulfilledExport = {
  id: string;
  surface: string;
  filters: FilterClause[];
  columns: string[];
  format: ExportFormat;
  rowCount: number;
  containsPii: boolean;
  reason: string;
};

export type FulfilExportResult =
  | { ok: true; request: FulfilledExport }
  | { ok: false; error: string; httpStatus: 404 | 409 | 410 };

/**
 * Redeem an approved request, once.
 *
 * The ExportLog row is written before the body is built, on purpose: an export
 * logged but never delivered is acceptable, one delivered but not logged is the
 * failure this whole mechanism exists to prevent.
 */
export async function fulfilExportRequest(
  input: { id: string },
  now: Date = new Date(),
): Promise<FulfilExportResult> {
  const notThere = { ok: false, error: "Not found.", httpStatus: 404 } as const;

  const ctx = await getStaffContext();
  if (!ctx || !ctx.capabilities.has("data.export")) return notThere;

  const request = await prisma.exportRequest.findUnique({ where: { id: input.id } });
  if (!request) return notThere;

  // 404, not 403: whether someone else's request id exists is not this
  // caller's business. `logs.view` makes another person's request visible in
  // the list, never redeemable: the approval was for the requester's purpose.
  if (request.staffId !== ctx.staffId) return notThere;
  // Checked again at download, not only at request time: money access taken
  // away in between must not be redeemable through an older approval.
  if (!surfaceFor(request.surface, ctx)) return notThere;

  if (request.status === "fulfilled") {
    return {
      ok: false,
      error: "That export has already been downloaded. Request it again if you still need it.",
      httpStatus: 409,
    };
  }
  if (request.status !== "approved") {
    return {
      ok: false,
      error: `That export is ${request.status}, so there is nothing to download yet.`,
      httpStatus: 409,
    };
  }

  if (request.expiresAt.getTime() <= now.getTime()) {
    await mutateAs(ctx, {
      action: "export.expire",
      entityType: "ExportRequest",
      entityId: request.id,
      reason: request.reason,
      before: { status: request.status },
      after: { status: "expired" },
      metadata: { surface: request.surface, expiresAt: request.expiresAt },
      run: (tx) =>
        tx.exportRequest.updateMany({
          where: { id: request.id, status: "approved" },
          data: { status: "expired" },
        }),
    });
    return {
      ok: false,
      error: "That approval lapsed. Ask for the export again.",
      httpStatus: 410,
    };
  }

  const format: ExportFormat = request.format === "xlsx" ? "xlsx" : "csv";
  const columns = Array.isArray(request.columns) ? (request.columns as unknown[]).map(String) : [];
  const filters = Array.isArray(request.filters) ? (request.filters as unknown as FilterClause[]) : [];

  const claimed = await mutateAs(ctx, {
    action: "export.fulfil",
    entityType: "ExportRequest",
    entityId: request.id,
    reason: request.reason,
    before: { status: request.status },
    after: { status: "fulfilled" },
    metadata: {
      surface: request.surface,
      rowCount: request.rowCount,
      containsPii: request.containsPii,
      format,
      approvedById: request.decidedById,
    },
    run: (tx) =>
      // The status guard is what makes a double download impossible: two tabs
      // both pass the check above, only one update matches.
      tx.exportRequest.updateMany({
        where: { id: request.id, status: "approved" },
        data: { status: "fulfilled", fulfilledAt: new Date() },
      }),
  });
  if (claimed.count !== 1) {
    return {
      ok: false,
      error: "That export has already been downloaded. Request it again if you still need it.",
      httpStatus: 409,
    };
  }

  await recordExport({
    surface: request.surface,
    rowCount: request.rowCount,
    containsPii: request.containsPii,
    filters: { clauses: filters, columns },
    approvedById: request.decidedById,
  });

  return {
    ok: true,
    request: {
      id: request.id,
      surface: request.surface,
      filters,
      columns,
      format,
      rowCount: request.rowCount,
      containsPii: request.containsPii,
      reason: request.reason,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Listing                                                                    */
/* -------------------------------------------------------------------------- */

export type ExportRequestSummary = {
  id: string;
  surface: string;
  surfaceLabel: string;
  requestedBy: string;
  mine: boolean;
  rowCount: number;
  containsPii: boolean;
  format: ExportFormat;
  reason: string;
  status: string;
  decisionNote: string | null;
  decidedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  /** True when this person may decide it — the approvals screen renders on this. */
  canDecide: boolean;
};

const DECIDABLE_LEVELS = new Set(["owner", "lead"]);

/**
 * The approvals screen.
 *
 * Gated by hand rather than through `requireCapability`, because `data.export`
 * is reason-gated: demanding a written reason before someone may *read* the
 * queue can only be satisfied by inventing one in the client, which is worse
 * than not asking. The capability itself is still required.
 */
export async function listExportRequests(
  input: { status?: string; limit?: number } = {},
): Promise<ExportRequestSummary[]> {
  const ctx = await getStaffContext();
  if (!ctx || !ctx.capabilities.has("data.export")) return [];

  const decider = DECIDABLE_LEVELS.has(ctx.level);
  const rows = await prisma.exportRequest.findMany({
    where: {
      ...(input.status ? { status: input.status } : {}),
      // Someone who cannot decide, and cannot read logs, sees only their own.
      ...(decider || ctx.capabilities.has("logs.view") ? {} : { staffId: ctx.staffId }),
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(input.limit ?? 100, 500),
    include: { staff: { select: { user: { select: { username: true } } } } },
  });

  return rows.map((row) => {
    const mine = row.staffId === ctx.staffId;
    return {
      id: row.id,
      surface: row.surface,
      surfaceLabel: surfaceOf(row.surface)?.label ?? row.surface,
      requestedBy: row.staff?.user?.username ?? "—",
      mine,
      rowCount: row.rowCount,
      containsPii: row.containsPii,
      format: row.format === "xlsx" ? "xlsx" : "csv",
      reason: row.reason,
      status: row.status,
      decisionNote: row.decisionNote,
      decidedAt: row.decidedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      canDecide: row.status === "pending" && decider && (!mine || ctx.level === "owner"),
    };
  });
}
