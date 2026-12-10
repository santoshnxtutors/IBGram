#!/usr/bin/env node
/**
 * Send every scheduled report that is due.
 *
 *   node scripts/reports/run-due.mjs
 *   node scripts/reports/run-due.mjs --dry-run
 *   node scripts/reports/run-due.mjs --id <reportId>     # one report, ignoring its schedule
 *
 * Meant for cron, every hour on the hour:
 *
 *   0 * * * * cd /path/to/app && node scripts/reports/run-due.mjs >> var/log/reports.log 2>&1
 *
 * Why this file duplicates things that already exist in src/app/admin/_lib:
 * it runs outside Next, so it can import neither TypeScript (this box is on
 * Node 20, which has no type stripping) nor any module that starts with
 * `import "server-only"` — that package throws on import and would kill the
 * process. Every mirrored block below is marked, and the authoritative copy is
 * named. Keeping the two in step is the job of
 * src/app/admin/_lib/__tests__/reports.test.ts, which imports both this file
 * and reports.ts and asserts the schedule maths agree.
 *
 * Posture on data leaving the building:
 *
 *   - Personal data is **masked** in every attachment. The scheduler holds
 *     nobody's `pii.reveal`, and a mailbox is outside the console.
 *   - Every send writes an ExportLog row against the report's owner, before
 *     the mail goes out, so an over-count is possible but an unlogged export
 *     is not.
 *   - Columns come from a fixed allow-list per surface, never from the stored
 *     view, so a crafted column name selects nothing.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/* ========================================================================== */
/* Schedule maths — MIRRORS computeNextRun in src/app/admin/_lib/reports.ts    */
/* ========================================================================== */

/** India Standard Time, +05:30. A constant: India observes no daylight saving. */
export const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;

function istParts(at) {
  const shifted = new Date(at.getTime() + IST_OFFSET_MINUTES * MINUTE_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    weekday: shifted.getUTCDay(),
  };
}

function istInstant(year, month, day, hour) {
  return new Date(Date.UTC(year, month, day, hour, 0, 0, 0) - IST_OFFSET_MINUTES * MINUTE_MS);
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function anchorDayOf(createdAt, fallback) {
  const at = createdAt == null ? fallback : new Date(createdAt);
  return Number.isNaN(at.getTime()) ? istParts(fallback).day : istParts(at).day;
}

/** The next instant strictly after `now` at which this report should send. */
export function computeNextRun(report, now) {
  const hour = Number(report.sendHour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`Report has an impossible send hour: ${report.sendHour}`);
  }
  const today = istParts(now);

  if (report.cadence === "daily") {
    const candidate = istInstant(today.year, today.month, today.day, hour);
    return candidate > now ? candidate : istInstant(today.year, today.month, today.day + 1, hour);
  }

  if (report.cadence === "weekly") {
    const weekday = Number.isInteger(Number(report.sendWeekday)) ? Number(report.sendWeekday) : 1;
    const ahead = (weekday - today.weekday + 7) % 7;
    const candidate = istInstant(today.year, today.month, today.day + ahead, hour);
    return candidate > now ? candidate : istInstant(today.year, today.month, today.day + ahead + 7, hour);
  }

  if (report.cadence !== "monthly") {
    throw new Error(`Report has an unknown cadence: ${report.cadence}`);
  }

  const anchor = anchorDayOf(report.createdAt, now);
  const thisMonth = istInstant(
    today.year,
    today.month,
    Math.min(anchor, daysInMonth(today.year, today.month)),
    hour,
  );
  if (thisMonth > now) return thisMonth;

  const rolled = today.month + 1;
  const year = today.year + Math.floor(rolled / 12);
  const month = ((rolled % 12) + 12) % 12;
  return istInstant(year, month, Math.min(anchor, daysInMonth(year, month)), hour);
}

/* ========================================================================== */
/* Surfaces — MIRRORS EXPORT_SURFACES in src/app/admin/_lib/export.ts          */
/* ========================================================================== */

/**
 * `model` is the Prisma delegate name, and always a fixed string from this map:
 * `prisma[name]` driven by stored data is how a report becomes an arbitrary
 * read of the database. `columns` is both the allow-list and the default order.
 *
 * ponytail: a second copy of the surface table, because the real one is
 * TypeScript behind `server-only`. Add a surface in both places. If this list
 * ever grows past a handful, move the table to a .mjs that export.ts imports
 * instead of maintaining two.
 */
const SURFACES = {
  leads: {
    label: "Leads",
    model: "contactLead",
    orderBy: { createdAt: "desc" },
    fieldTypes: {
      status: "enum",
      inquiryType: "text",
      sourcePage: "text",
      name: "text",
      email: "text",
      phone: "text",
      createdAt: "date",
    },
    columns: [
      ["id", "ID"],
      ["name", "Name", "name"],
      ["email", "Email", "email"],
      ["phone", "Phone", "phone"],
      ["inquiryType", "Enquiry type"],
      ["status", "Status"],
      ["sourcePage", "Source page"],
      ["message", "Message"],
      ["createdAt", "Received"],
    ],
  },

  tutors: {
    label: "Tutors",
    model: "tutor",
    orderBy: { createdAt: "desc" },
    baseWhere: { deletedAt: null },
    fieldTypes: {
      status: "enum",
      verified: "boolean",
      approved: "boolean",
      currency: "text",
      experienceYears: "number",
      rating: "number",
      displayName: "text",
      email: "text",
      createdAt: "date",
    },
    columns: [
      ["id", "ID"],
      ["slug", "Slug"],
      ["displayName", "Name", "name"],
      ["email", "Email", "email"],
      ["phone", "Phone", "phone"],
      ["status", "Status"],
      ["verified", "Verified"],
      ["approved", "Approved"],
      ["experienceYears", "Years of experience"],
      ["rating", "Rating"],
      ["reviewCount", "Reviews"],
      ["hourlyRate", "Hourly rate"],
      ["currency", "Currency"],
      ["createdAt", "Joined"],
    ],
  },

  payments: {
    label: "Payments",
    model: "payment",
    orderBy: { createdAt: "desc" },
    fieldTypes: {
      status: "enum",
      currency: "text",
      amount: "number",
      orderId: "text",
      customerEmail: "text",
      customerName: "text",
      tutorName: "text",
      paidAt: "date",
      createdAt: "date",
    },
    columns: [
      ["id", "ID"],
      ["orderId", "Order / invoice"],
      ["status", "Status"],
      ["amount", "Amount"],
      ["currency", "Currency"],
      ["customerName", "Customer", "name"],
      ["customerEmail", "Customer email", "email"],
      ["customerPhone", "Customer phone", "phone"],
      ["tutorName", "Tutor"],
      ["paymentMethod", "Method"],
      ["gatewayPaymentId", "Gateway payment", "ref"],
      ["bankReference", "Bank reference", "ref"],
      ["paidAt", "Paid"],
      ["createdAt", "Created"],
    ],
  },

  demos: {
    label: "Demo requests",
    model: "demoRequest",
    orderBy: { preferredAt: "desc" },
    fieldTypes: { status: "enum", subject: "text", preferredAt: "date", createdAt: "date" },
    columns: [
      ["id", "ID"],
      ["studentId", "Student"],
      ["tutorId", "Tutor"],
      ["subject", "Subject"],
      ["status", "Status"],
      ["preferredAt", "Preferred time"],
      ["notes", "Notes"],
      ["createdAt", "Requested"],
    ],
  },
};

/** An attachment anyone can open in a mail client. 50k rows is not that. */
const MAX_REPORT_ROWS = 5_000;

function columnsFor(surface, requested) {
  const all = surface.columns.map(([key, label, pii]) => ({ key, label, pii }));
  if (!Array.isArray(requested) || requested.length === 0) return all;
  const byKey = new Map(all.map((column) => [column.key, column]));
  const picked = requested.map((key) => byKey.get(key)).filter(Boolean);
  return picked.length > 0 ? picked : all;
}

/* ========================================================================== */
/* Filters — MIRRORS toPrismaWhere in src/app/admin/_ui/ledger-filters.ts      */
/* ========================================================================== */

function coerce(type, value) {
  if (type === "number") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (type === "date") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (type === "boolean") return value === "true";
  return value;
}

/**
 * Compile stored clauses into a Prisma `where`.
 *
 * Clauses naming a field the surface does not publish are dropped, so a view
 * saved against a column that was since removed degrades to fewer filters —
 * never to a wider query than the surface allows.
 */
export function toWhere(clauses, fieldTypes) {
  if (!Array.isArray(clauses)) return {};
  const and = [];

  for (const clause of clauses) {
    if (!clause || typeof clause !== "object") continue;
    const type = fieldTypes[clause.key];
    if (!type) continue;

    const single = Array.isArray(clause.value) ? clause.value[0] : clause.value;
    let leaf;

    switch (clause.op) {
      case "is":
        leaf = coerce(type, String(single ?? ""));
        break;
      case "not":
        leaf = { not: coerce(type, String(single ?? "")) };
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
        const bound = coerce(type, String(single ?? ""));
        if (bound === null) continue;
        leaf = { [clause.op]: bound };
        break;
      }
      case "between": {
        const values = Array.isArray(clause.value) ? clause.value : [];
        const low = coerce(type, values[0] ?? "");
        const high = coerce(type, values[1] ?? "");
        if (low === null || high === null) continue;
        leaf = { gte: low, lte: high };
        break;
      }
      case "in": {
        const values = (Array.isArray(clause.value) ? clause.value : [clause.value ?? ""])
          .map((value) => coerce(type, String(value)))
          .filter((value) => value !== null);
        if (values.length === 0) continue;
        leaf = { in: values };
        break;
      }
      case "empty":
        leaf = type === "text" ? { in: [null, ""] } : null;
        break;
      case "notEmpty":
        leaf = type === "text" ? { notIn: [null, ""] } : { not: null };
        break;
      default:
        continue;
    }

    and.push({ [clause.key]: leaf });
  }

  // AND rather than a merged object: two clauses on the same field would
  // otherwise overwrite each other and silently drop half the filter.
  return and.length === 0 ? {} : { AND: and };
}

/* ========================================================================== */
/* Masking — MIRRORS src/app/admin/_lib/masking.ts                             */
/* ========================================================================== */

function maskPhone(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return "•".repeat(Math.max(raw.length, 3));
  const keep = digits.slice(-3);
  const dial = raw.startsWith("+") ? `+${digits.slice(0, Math.max(0, digits.length - 10))} ` : "";
  const hidden = Math.max(1, digits.length - keep.length - (dial ? dial.replace(/\D/g, "").length : 0));
  return `${dial}${"•".repeat(Math.min(hidden, 8))}${keep}`;
}

function maskEmail(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const at = raw.lastIndexOf("@");
  if (at <= 0) return raw.length <= 1 ? "•" : `${raw[0]}${"•".repeat(Math.min(raw.length - 1, 6))}`;
  const local = raw.slice(0, at);
  return `${local[0] ?? ""}${"•".repeat(Math.min(Math.max(local.length - 1, 1), 6))}${raw.slice(at)}`;
}

function maskName(value) {
  const parts = String(value ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  const [first, ...rest] = parts;
  return rest.length === 0 ? first : `${first} ${rest.map((part) => `${part[0]}.`).join(" ")}`;
}

function maskRef(value, keep = 4) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  if (raw.length <= keep) return "•".repeat(raw.length || 3);
  return `${"•".repeat(Math.min(raw.length - keep, 8))}${raw.slice(-keep)}`;
}

export function maskValue(kind, value) {
  if (value === null || value === undefined) return value;
  if (kind === "phone") return maskPhone(value);
  if (kind === "email") return maskEmail(value);
  if (kind === "name") return maskName(value);
  if (kind === "ref") return maskRef(value);
  return value;
}

/* ========================================================================== */
/* Renderers — MIRRORS toCsv / toXlsx in src/app/admin/_lib/export.ts          */
/* ========================================================================== */

function toText(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") {
    // A Prisma Decimal, which must render as "1200.50" and not "[object Object]".
    const own = value.toString;
    if (typeof own === "function" && own !== Object.prototype.toString) return own.call(value);
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return "";
    }
  }
  return String(value);
}

/** Leading characters a spreadsheet reads as the start of an expression. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

function csvField(value) {
  const text = toText(value);
  // Only strings can carry a formula; a number we formatted ourselves must stay
  // numeric, or every amount column arrives as text.
  const safe = typeof value === "string" && FORMULA_LEAD.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows, columns) {
  const lines = [columns.map((column) => csvField(column.label)).join(",")];
  for (const row of rows) lines.push(columns.map((column) => csvField(row[column.key])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function xmlText(value) {
  return String(value)
    .replace(XML_FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function xmlCell(value, style) {
  const attr = style ? ` ss:StyleID="${style}"` : "";
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<Cell${attr}><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `<Cell${attr}><Data ss:Type="DateTime">${value.toISOString().replace(/Z$/, "")}</Data></Cell>`;
  }
  // No formula neutralising: ss:Type="String" tells Excel the cell is text, and
  // a formula would have to arrive as an ss:Formula attribute this never emits.
  return `<Cell${attr}><Data ss:Type="String">${xmlText(toText(value))}</Data></Cell>`;
}

/**
 * A SpreadsheetML 2003 workbook, served as .xls.
 *
 * No xlsx writer is in `dependencies` and adding one for this is not worth a
 * supply-chain entry; Excel, LibreOffice and Google Sheets all open this.
 */
export function toSpreadsheetMl(rows, columns, label = "Report") {
  const sheet = (String(label).replace(/[[\]:*?/\\]/g, " ").trim() || "Report").slice(0, 31);
  const header = columns.map((column) => xmlCell(column.label, "head")).join("");
  const body = rows
    .map((row) => `<Row>${columns.map((column) => xmlCell(row[column.key])).join("")}</Row>`)
    .join("");

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\r\n' +
    '<?mso-application progid="Excel.Sheet"?>\r\n' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"' +
    ' xmlns:o="urn:schemas-microsoft-com:office:office"' +
    ' xmlns:x="urn:schemas-microsoft-com:office:excel"' +
    ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    '<Styles><Style ss:ID="head"><Font ss:Bold="1"/></Style></Styles>' +
    `<Worksheet ss:Name="${xmlText(sheet)}"><Table>` +
    `<Row>${header}</Row>${body}` +
    "</Table></Worksheet></Workbook>"
  );
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "report";
}

/* ========================================================================== */
/* Rendering one report                                                       */
/* ========================================================================== */

/**
 * Fetch and format a report's attachment.
 *
 * Exported so `--dry-run` and a future in-process scheduler share one path:
 * a renderer only the real send uses is a renderer nobody has tested.
 */
export async function renderReport(prisma, report) {
  const view = report.savedView;
  const surface = view && Object.hasOwn(SURFACES, view.surface) ? SURFACES[view.surface] : null;
  if (!surface) {
    throw new Error(`"${view?.surface ?? "?"}" is not a surface a report can be sent for.`);
  }

  const columns = columnsFor(surface, Array.isArray(view.columns) ? view.columns : []);
  const compiled = toWhere(view.filters, surface.fieldTypes);
  const where = surface.baseWhere ? { ...surface.baseWhere, ...compiled } : compiled;

  const delegate = prisma[surface.model];
  if (!delegate) throw new Error(`Prisma has no "${surface.model}" model.`);

  const fetched = await delegate.findMany({
    where,
    // Built from the allow-list, so a crafted column name selects nothing.
    select: Object.fromEntries(columns.map((column) => [column.key, true])),
    orderBy: surface.orderBy,
    // One extra row, purely to know whether the ceiling cut the report short.
    take: MAX_REPORT_ROWS + 1,
  });

  const truncated = fetched.length > MAX_REPORT_ROWS;
  const rows = fetched.slice(0, MAX_REPORT_ROWS).map((row) => {
    const masked = { ...row };
    for (const column of columns) {
      if (column.pii) masked[column.key] = maskValue(column.pii, row[column.key]);
    }
    return masked;
  });

  const xlsx = report.format === "xlsx";
  const stamp = new Date().toISOString().slice(0, 10);

  return {
    rows,
    columns,
    truncated,
    containsPii: columns.some((column) => Boolean(column.pii)),
    filters: Array.isArray(view.filters) ? view.filters : [],
    surfaceKey: view.surface,
    surfaceLabel: surface.label,
    body: xlsx ? toSpreadsheetMl(rows, columns, surface.label) : toCsv(rows, columns),
    filename: `${slug(report.name)}-${stamp}.${xlsx ? "xls" : "csv"}`,
    contentType: xlsx ? "application/vnd.ms-excel" : "text/csv; charset=utf-8",
  };
}

function emailBody(report, rendered) {
  const lines = [
    `${rendered.rows.length} ${rendered.rows.length === 1 ? "row" : "rows"} from "${report.savedView.name}" (${rendered.surfaceLabel}).`,
    rendered.truncated
      ? `Cut short at ${MAX_REPORT_ROWS} rows — open the view in the console for the rest.`
      : null,
    rendered.containsPii
      ? "Names, emails, phone numbers and references are masked: this attachment is outside the console."
      : null,
    "",
    `Scheduled by: ${report.staffId}`,
    `Attachment: ${rendered.filename}`,
  ].filter((line) => line !== null);

  const text = lines.join("\n");
  const html = `<p>${lines
    .map((line) => (line === "" ? "" : xmlText(line)))
    .join("<br>")}</p>`;
  return { text, html };
}

/* ========================================================================== */
/* Delivery                                                                   */
/* ========================================================================== */

/**
 * The same SMTP contract as src/lib/mail.ts — SES over STARTTLS on 587, with
 * SMTP_HOST / SMTP_USER / SMTP_PASS from .env. Credentials are never invented
 * here: with none configured the attachment is written to disk instead and the
 * report records that delivery is not set up.
 */
async function makeTransport() {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  const { default: nodemailer } = await import("nodemailer");
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: false,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
}

function writeToDisk(rendered) {
  const dir = resolve(process.cwd(), "tmp", "reports");
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, rendered.filename);
  writeFileSync(path, rendered.body, "utf8");
  return path;
}

/* ========================================================================== */
/* Entry point                                                                */
/* ========================================================================== */

export async function main(argv = process.argv.slice(2)) {
  const dryRun = argv.includes("--dry-run");
  const onlyIndex = argv.indexOf("--id");
  const onlyId = onlyIndex >= 0 ? argv[onlyIndex + 1] : null;

  // `--id` with nothing after it used to fall through to "every due report",
  // which is the opposite of what someone narrowing to one report wants.
  if (onlyIndex >= 0 && (!onlyId || onlyId.startsWith("--"))) {
    console.error("[reports] --id needs a report id after it.");
    return 1;
  }

  const { default: dotenv } = await import("dotenv");
  dotenv.config({ quiet: true });

  if (!process.env.DATABASE_URL) {
    console.error("[reports] DATABASE_URL is not set. Nothing to do.");
    return 1;
  }

  const { PrismaClient } = await import("@prisma/client");

  // Prisma's default pool is cores*2+1, which on a fat box is a dozen-odd
  // connections for a script that runs four queries. src/lib/db.ts constrains
  // the app's pool for the same reason: this database has been starved of
  // slots before, and a cron job is the last thing that should do it.
  const url = process.env.DATABASE_URL;
  const constrained = url.includes("connection_limit=")
    ? url
    : `${url}${url.includes("?") ? "&" : "?"}connection_limit=2&pool_timeout=10`;
  const prisma = new PrismaClient({ datasourceUrl: constrained });

  const now = new Date();
  let sent = 0;
  let failed = 0;

  try {
    let due;
    try {
      due = await prisma.scheduledReport.findMany({
        where: onlyId
          ? { id: onlyId }
          : { active: true, nextRunAt: { not: null, lte: now } },
        orderBy: { nextRunAt: "asc" },
        // `include`, never `select`: a monthly report anchors to its own
        // `createdAt`, so narrowing this to the fields obviously in use would
        // drop that silently and re-anchor every monthly report to the day the
        // cron happened to run.
        include: { savedView: { select: { name: true, surface: true, filters: true, columns: true } } },
      });
    } catch (error) {
      if (error?.code === "P2021" || error?.code === "42P01") {
        console.error("[reports] The ScheduledReport table does not exist yet — run the migration first.");
        return 1;
      }
      throw error;
    }

    if (due.length === 0) {
      console.log(`[reports] Nothing due at ${now.toISOString()}.`);
      return 0;
    }

    const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
    if (!smtpConfigured) {
      // Said in a dry run too: "would send to five people" is misleading when
      // the box cannot send at all, and that is exactly what a dry run is for.
      console.warn(
        "[reports] EMAIL DELIVERY IS NOT CONFIGURED (SMTP_HOST / SMTP_USER / SMTP_PASS are unset).",
      );
      console.warn("[reports] Reports will be written to tmp/reports/ instead of being sent.");
    }
    const transport = dryRun || !smtpConfigured ? null : await makeTransport();

    for (const report of due) {
      const label = `"${report.name}" (${report.id})`;
      let deliveryError = null;

      try {
        const recipients = Array.isArray(report.recipients)
          ? report.recipients.filter((entry) => typeof entry === "string" && entry.includes("@"))
          : [];
        if (recipients.length === 0) throw new Error("The report has no valid recipients.");

        const rendered = await renderReport(prisma, report);
        const { text, html } = emailBody(report, rendered);

        if (dryRun) {
          console.log(
            `[reports] DRY RUN ${label}: ${rendered.rows.length} rows, ${rendered.filename}, ` +
              `to ${recipients.join(", ")}; next run would be ` +
              `${computeNextRun(report, now).toISOString()}`,
          );
          sent += 1;
          continue;
        }

        // Logged BEFORE the data moves. An over-count is recoverable; an
        // unlogged export is not.
        await prisma.exportLog.create({
          data: {
            staffId: report.staffId,
            surface: rendered.surfaceKey,
            filters: { scheduledReportId: report.id, clauses: rendered.filters },
            rowCount: rendered.rows.length,
            containsPii: rendered.containsPii,
          },
        });

        if (transport) {
          await transport.sendMail({
            from: process.env.MAIL_FROM || "IB Gram <noreply@ibgram.com>",
            replyTo: process.env.MAIL_REPLY_TO || undefined,
            to: recipients.join(", "),
            subject: `${report.name} — ${new Date().toISOString().slice(0, 10)}`,
            text,
            html,
            attachments: [
              { filename: rendered.filename, content: rendered.body, contentType: rendered.contentType },
            ],
          });
          console.log(
            `[reports] Sent ${label}: ${rendered.rows.length} rows to ${recipients.length} recipient(s).`,
          );
        } else {
          const path = writeToDisk(rendered);
          deliveryError = `Email delivery is not configured; the report was written to ${path}.`;
          console.log(`[reports] Wrote ${label} to ${path} (${rendered.rows.length} rows).`);
        }

        sent += 1;
      } catch (error) {
        failed += 1;
        deliveryError = error instanceof Error ? error.message : String(error);
        console.error(`[reports] FAILED ${label}: ${deliveryError}`);
      }

      if (dryRun) continue;

      // The run is recorded whether it worked or not, and the schedule advances
      // either way: a report that fails every night must not pile up as an
      // ever-growing backlog of overdue sends.
      try {
        await prisma.scheduledReport.update({
          where: { id: report.id },
          data: {
            lastRunAt: new Date(),
            lastError: deliveryError ? deliveryError.slice(0, 500) : null,
            nextRunAt: computeNextRun(report, new Date()),
          },
        });
      } catch (error) {
        console.error(`[reports] Could not record the run for ${label}:`, error);
      }
    }

    console.log(
      `[reports] Done: ${due.length} due, ${sent} ${dryRun ? "previewed" : "delivered"}, ${failed} failed.`,
    );
    return failed > 0 ? 1 : 0;
  } finally {
    await prisma.$disconnect();
  }
}

// Only when run as a command. Importing this file — the schedule test does,
// to check its maths against reports.ts — must not touch the database.
//
// RETIRED as a cron job. Scheduled reports are sent by the app's own tick
// (`/api/automation/tick` → `report-sender.ts`), which mails a link and a row
// count and NO rows. A server crontab still running this would send every
// report twice, one copy with masked rows the reports page says emails never
// carry. So the command refuses unless forced for a one-off manual send.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && !process.argv.includes("--force-legacy")) {
  console.error(
    "[reports] run-due.mjs is retired: the app's scheduler sends due reports (link only, no rows). " +
      "Remove this crontab line. Pass --force-legacy for a one-off manual send.",
  );
  process.exit(0);
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2).filter((arg) => arg !== "--force-legacy"))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error("[reports] Unhandled failure:", error);
      process.exit(1);
    });
}
