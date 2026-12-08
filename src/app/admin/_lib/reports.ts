import "server-only";

import { randomUUID } from "node:crypto";

import { notFound } from "next/navigation";

import { prisma } from "@/lib/db";
import { getStaffContext, isMissingTableError, requireConfirmed, type StaffContext } from "./access";
import { mutate } from "./audit";
import { isQueryableSurface } from "./surface-query";
import { getSurface } from "./surfaces";

/**
 * Scheduled reports: a saved view, mailed on a timer.
 *
 * A report adds no query language of its own. It points at a SavedView and
 * inherits that view's surface, filters, columns and sort, so "what arrives in
 * the inbox" and "what I see when I open the tab" cannot drift apart — the
 * only way to change the contents of a report is to change the view it names.
 *
 * Three decisions worth knowing:
 *
 *   1. **Times are IST, explicitly.** The team works in one timezone, and
 *      `sendHour` means 8am in Gurugram whether the box runs in UTC or not.
 *      Every conversion here is arithmetic on a fixed +05:30 offset rather
 *      than `toLocaleString` or a server locale, because India observes no
 *      daylight saving and the offset is therefore a constant, not a lookup.
 *   2. **`data.export` is the capability, but not via `requireCapability`.**
 *      A schedule is an export that repeats, so the export capability is the
 *      right gate. It is also in REASON_REQUIRED, and `requireCapability`
 *      refuses a call that carries no reason — which would make it impossible
 *      to rename a report without inventing a sentence. The capability is
 *      therefore checked directly, and the reason is demanded at the two
 *      moments that actually matter: turning a report on, and deleting one.
 *   3. **`computeNextRun` is pure.** The scheduler, the preview in the form
 *      and the test all call the same function, so a schedule the form showed
 *      you is the schedule that runs.
 */

export class ReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportError";
  }
}

/* -------------------------------------------------------------------------- */
/* Shape and validation — pure, no database                                   */
/* -------------------------------------------------------------------------- */

export const CADENCES = ["daily", "weekly", "monthly"] as const;
export type Cadence = (typeof CADENCES)[number];

/** Matches the console's own export formats, because the renderer is shared. */
export const REPORT_FORMATS = ["csv", "xlsx"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const MAX_RECIPIENTS = 20;
export const MAX_REPORT_NAME = 80;
/** RFC 5321 caps a whole address at 254 characters. */
const MAX_EMAIL_LENGTH = 254;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Deliberately stricter than RFC 5322, which permits quoted locals and
 * comments that no mail client here will ever produce. The point of this check
 * is to catch a typo before it becomes twenty bounces a week, so it rejects
 * anything without a dotted domain and anything carrying a character that
 * would need quoting.
 */
const EMAIL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function isCadence(value: unknown): value is Cadence {
  return typeof value === "string" && (CADENCES as readonly string[]).includes(value);
}

export function isReportFormat(value: unknown): value is ReportFormat {
  return typeof value === "string" && (REPORT_FORMATS as readonly string[]).includes(value);
}

/** Why this address is unusable, or null. Non-throwing so a chip can show it. */
export function emailProblem(raw: unknown): string | null {
  if (typeof raw !== "string") return "That is not an email address.";
  const address = raw.trim();
  if (!address) return "Enter an email address.";
  if (address.length > MAX_EMAIL_LENGTH) return "That address is too long to be real.";
  if (!EMAIL.test(address)) return `"${address}" is not a valid email address.`;
  return null;
}

export function normaliseCadence(value: unknown): Cadence {
  if (!isCadence(value)) {
    throw new ReportError(`Pick a cadence: ${CADENCES.join(", ")}.`);
  }
  return value;
}

export function normaliseFormat(value: unknown): ReportFormat {
  if (value === undefined || value === null || value === "") return "csv";
  if (!isReportFormat(value)) {
    throw new ReportError(`Pick a format: ${REPORT_FORMATS.join(" or ")}.`);
  }
  return value;
}

export function normaliseSendHour(value: unknown): number {
  const hour = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new ReportError("The send hour must be a whole number between 0 and 23 (IST).");
  }
  return hour;
}

export function normaliseSendWeekday(value: unknown): number {
  // Defaulted rather than rejected: the column is non-null and the daily and
  // monthly cadences never read it, so a form that omits it is not an error.
  if (value === undefined || value === null || value === "") return 1;
  const weekday = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new ReportError("The weekday must be a whole number between 0 (Sunday) and 6 (Saturday).");
  }
  return weekday;
}

export function normaliseReportName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ReportError("Give the report a name.");
  if (name.length > MAX_REPORT_NAME) {
    throw new ReportError(`Keep the name to ${MAX_REPORT_NAME} characters or fewer.`);
  }
  return name;
}

/**
 * The recipient list, lower-cased and de-duplicated.
 *
 * Case folding happens before the cap is counted, so the same mailbox written
 * three ways cannot be used to push a genuinely larger list past the limit.
 */
export function normaliseRecipients(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new ReportError("Add at least one recipient.");
  }

  const seen = new Set<string>();
  for (const entry of input) {
    const problem = emailProblem(entry);
    if (problem) throw new ReportError(problem);
    seen.add((entry as string).trim().toLowerCase());
  }

  const recipients = [...seen];
  if (recipients.length === 0) {
    throw new ReportError("Add at least one recipient.");
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw new ReportError(
      `A report can go to at most ${MAX_RECIPIENTS} addresses. Use a mailing list for anything wider.`,
    );
  }
  return recipients;
}

/* -------------------------------------------------------------------------- */
/* Schedule maths — pure, IST, and the single source of every send time       */
/* -------------------------------------------------------------------------- */

/** India Standard Time, +05:30. A constant: India observes no daylight saving. */
export const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;

export type ReportSchedule = {
  cadence: string;
  sendHour: number;
  sendWeekday: number;
  /**
   * Anchors the monthly cadence to a day of the month, so a report set up on
   * the 28th keeps landing on the 28th. There is no `sendDay` column: the day
   * a monthly report was created is the day it recurs on, which is what people
   * mean by "monthly" and needs nothing stored.
   */
  createdAt?: Date | string | number | null;
};

type IstParts = { year: number; month: number; day: number; hour: number; weekday: number };

/**
 * The civil IST fields of a UTC instant.
 *
 * Shifting the instant and then reading its UTC fields gives IST wall-clock
 * numbers on any host, which `getHours()` would not: that answers in whatever
 * zone the process happens to be started in.
 */
function istParts(at: Date): IstParts {
  const shifted = new Date(at.getTime() + IST_OFFSET_MINUTES * MINUTE_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    weekday: shifted.getUTCDay(),
  };
}

/** The UTC instant at which IST reads `year-month-day hour:00`. */
function istInstant(year: number, month: number, day: number, hour: number): Date {
  // Date.UTC normalises out-of-range day and month values, which is what makes
  // "tomorrow" and "next month" below plain addition rather than calendar code.
  return new Date(Date.UTC(year, month, day, hour, 0, 0, 0) - IST_OFFSET_MINUTES * MINUTE_MS);
}

function daysInMonth(year: number, month: number): number {
  // Day 0 of the following month is the last day of this one.
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function anchorDayOf(createdAt: ReportSchedule["createdAt"], fallback: Date): number {
  const at = createdAt == null ? fallback : new Date(createdAt);
  return Number.isNaN(at.getTime()) ? istParts(fallback).day : istParts(at).day;
}

/**
 * The next instant, strictly after `now`, at which this report should send.
 *
 * Strictly after matters: returning `now` itself would have the scheduler pick
 * the same report up again on its next tick and mail it twice.
 */
export function computeNextRun(report: ReportSchedule, now: Date): Date {
  const hour = normaliseSendHour(report.sendHour);
  const cadence = normaliseCadence(report.cadence);
  const today = istParts(now);

  if (cadence === "daily") {
    const candidate = istInstant(today.year, today.month, today.day, hour);
    return candidate > now ? candidate : istInstant(today.year, today.month, today.day + 1, hour);
  }

  if (cadence === "weekly") {
    const weekday = normaliseSendWeekday(report.sendWeekday);
    const ahead = (weekday - today.weekday + 7) % 7;
    const candidate = istInstant(today.year, today.month, today.day + ahead, hour);
    return candidate > now ? candidate : istInstant(today.year, today.month, today.day + ahead + 7, hour);
  }

  // Monthly. The anchor day is clamped to the length of the target month, so a
  // report anchored to the 31st lands on the 28th in February and the 30th in
  // April rather than skidding into the following month.
  const anchor = anchorDayOf(report.createdAt, now);
  const thisMonth = istInstant(today.year, today.month, Math.min(anchor, daysInMonth(today.year, today.month)), hour);
  if (thisMonth > now) return thisMonth;

  const nextMonth = today.month + 1;
  const year = today.year + Math.floor(nextMonth / 12);
  const month = ((nextMonth % 12) + 12) % 12;
  return istInstant(year, month, Math.min(anchor, daysInMonth(year, month)), hour);
}

/** The next `count` send times, for the preview the form shows before saving. */
export function nextRuns(report: ReportSchedule, now: Date, count = 3): Date[] {
  const runs: Date[] = [];
  let cursor = now;
  for (let index = 0; index < count; index += 1) {
    const next = computeNextRun(report, cursor);
    runs.push(next);
    // One millisecond past the hit, so the following iteration cannot return it.
    cursor = new Date(next.getTime() + 1);
  }
  return runs;
}

/**
 * "Mon 10 Nov 2026, 08:00 IST".
 *
 * Built from fields rather than `toLocaleString` because the server and the
 * browser can resolve different default locales, and a label that differs
 * between them is a hydration error.
 */
export function formatIstLabel(at: Date): string {
  const parts = istParts(at);
  const hh = String(parts.hour).padStart(2, "0");
  return `${WEEKDAY_SHORT[parts.weekday]} ${parts.day} ${MONTH_SHORT[parts.month]} ${parts.year}, ${hh}:00 IST`;
}

/** "Every weekday at 08:00 IST" — the schedule in one sentence. */
export function describeSchedule(report: ReportSchedule): string {
  const hour = `${String(normaliseSendHour(report.sendHour)).padStart(2, "0")}:00 IST`;
  const cadence = normaliseCadence(report.cadence);
  if (cadence === "daily") return `Every day at ${hour}`;
  if (cadence === "weekly") {
    return `Every ${WEEKDAY_NAMES[normaliseSendWeekday(report.sendWeekday)]} at ${hour}`;
  }
  return `Monthly on day ${anchorDayOf(report.createdAt, new Date(0))} at ${hour}`;
}

/* -------------------------------------------------------------------------- */
/* Storage                                                                    */
/* -------------------------------------------------------------------------- */

export type ScheduledReport = {
  id: string;
  savedViewId: string;
  savedViewName: string;
  surface: string;
  staffId: string;
  name: string;
  cadence: Cadence;
  sendHour: number;
  sendWeekday: number;
  recipients: string[];
  format: ReportFormat;
  active: boolean;
  lastRunAt: Date | null;
  lastError: string | null;
  nextRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** The schedule in one sentence, so a list needs no date code of its own. */
  summary: string;
};

const REPORT_SELECT = {
  id: true,
  savedViewId: true,
  staffId: true,
  name: true,
  cadence: true,
  sendHour: true,
  sendWeekday: true,
  recipients: true,
  format: true,
  active: true,
  lastRunAt: true,
  lastError: true,
  nextRunAt: true,
  createdAt: true,
  updatedAt: true,
  savedView: { select: { name: true, surface: true } },
} as const;

type ReportRow = {
  id: string;
  savedViewId: string;
  staffId: string;
  name: string;
  cadence: string;
  sendHour: number;
  sendWeekday: number;
  recipients: unknown;
  format: string;
  active: boolean;
  lastRunAt: Date | null;
  lastError: string | null;
  nextRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  savedView?: { name: string; surface: string } | null;
};

/** Stored recipients are re-checked on read: the column is Json, not a type. */
function readRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && emailProblem(entry) === null);
}

function toReport(row: ReportRow): ScheduledReport {
  const cadence = isCadence(row.cadence) ? row.cadence : "weekly";
  return {
    id: row.id,
    savedViewId: row.savedViewId,
    savedViewName: row.savedView?.name ?? "(deleted view)",
    surface: row.savedView?.surface ?? "",
    staffId: row.staffId,
    name: row.name,
    cadence,
    sendHour: row.sendHour,
    sendWeekday: row.sendWeekday,
    recipients: readRecipients(row.recipients),
    format: isReportFormat(row.format) ? row.format : "csv",
    active: row.active,
    lastRunAt: row.lastRunAt,
    lastError: row.lastError,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    summary: describeSchedule({
      cadence,
      sendHour: row.sendHour,
      sendWeekday: row.sendWeekday,
      createdAt: row.createdAt,
    }),
  };
}

/** The migration may not have run yet; a missing table must not take a page down. */
async function readOrEmpty<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingTableError(error)) return fallback;
    throw error;
  }
}

function asFriendlyError(error: unknown): never {
  if (isMissingTableError(error)) {
    throw new ReportError("Scheduled reports are not available yet — the database migration has not been run.");
  }
  if (error && typeof error === "object" && (error as { code?: unknown }).code === "P2003") {
    throw new ReportError("That saved view no longer exists.");
  }
  throw error;
}

/**
 * The capability gate. See decision 2 in the module comment for why this is
 * not `requireCapability("data.export")`.
 */
async function requireScheduler(): Promise<StaffContext> {
  const ctx = await getStaffContext();
  if (!ctx) notFound();
  if (!ctx.capabilities.has("data.export")) notFound();
  if (ctx.staffId.startsWith("env:")) {
    // ScheduledReport.staffId is a foreign key onto StaffMember, which the
    // cutover owner has no row in. Refusing here is a sentence instead of a P2003.
    throw new ReportError(
      "Scheduled reports need a staff record. Ask an owner to add you to the staff directory first.",
    );
  }
  return ctx;
}

/** The report, if this person owns it. A schedule is not shareable: it mails data. */
async function requireOwned(id: string, ctx: StaffContext): Promise<ScheduledReport> {
  if (typeof id !== "string" || !id) throw new ReportError("Which report?");
  const row = await readOrEmpty(
    () => prisma.scheduledReport.findUnique({ where: { id }, select: REPORT_SELECT }),
    null,
  );
  if (!row) throw new ReportError("That report no longer exists.");
  const report = toReport(row as unknown as ReportRow);
  if (report.staffId !== ctx.staffId) {
    throw new ReportError("That report belongs to someone else, so only they can change it.");
  }
  return report;
}

export type CreateReportInput = {
  savedViewId: string;
  name: string;
  cadence: unknown;
  sendHour: unknown;
  sendWeekday?: unknown;
  recipients: unknown;
  format?: unknown;
  /**
   * Optional on create, and recorded on the audit row when given. Required by
   * `setReportActive(true)` and `deleteReport`, which are the two calls that
   * start or destroy a recurring flow of data.
   */
  reason?: string;
};

export async function createReport(input: CreateReportInput, now: Date = new Date()): Promise<ScheduledReport> {
  const ctx = await requireScheduler();

  const name = normaliseReportName(input.name);
  const cadence = normaliseCadence(input.cadence);
  const sendHour = normaliseSendHour(input.sendHour);
  const sendWeekday = normaliseSendWeekday(input.sendWeekday);
  const recipients = normaliseRecipients(input.recipients);
  const format = normaliseFormat(input.format);
  const savedViewId = typeof input.savedViewId === "string" ? input.savedViewId.trim() : "";
  if (!savedViewId) throw new ReportError("Pick the saved view this report should send.");

  // Checked before the write so a view belonging to someone else cannot be
  // turned into a mailing list by anyone who learns its id.
  const view = await readOrEmpty(
    () => prisma.savedView.findUnique({ where: { id: savedViewId }, select: { staffId: true, name: true, surface: true } }),
    null,
  );
  if (!view) throw new ReportError("That saved view no longer exists.");
  if (view.staffId !== ctx.staffId) {
    throw new ReportError("You can only schedule your own saved views. Duplicate the view first.");
  }
  // The sender refuses a list it cannot count, so such a report would never arrive.
  if (!isQueryableSurface(view.surface)) {
    const list = getSurface(view.surface)?.label ?? view.surface;
    throw new ReportError(
      `Scheduled reports cannot count the ${list} list yet, so this one would never be sent. Pick a view on the leads or tutors list.`,
    );
  }

  // The schedule is computed here rather than left null, so the row is due at a
  // known time the moment it is created instead of on the scheduler's whim.
  const nextRunAt = computeNextRun({ cadence, sendHour, sendWeekday, createdAt: now }, now);

  // Generated here, not by the column default, so the audit row written inside
  // the same transaction can name the entity it created.
  const id = randomUUID();

  try {
    const row = await mutate({
      action: "report.create",
      entityType: "ScheduledReport",
      entityId: id,
      reason: input.reason,
      after: { name, cadence, sendHour, sendWeekday, format, recipientCount: recipients.length, nextRunAt },
      metadata: { savedViewId, savedViewName: view.name, recipients },
      run: (tx) =>
        tx.scheduledReport.create({
          data: {
            id,
            savedViewId,
            staffId: ctx.staffId,
            name,
            cadence,
            sendHour,
            sendWeekday,
            recipients: recipients as never,
            format,
            active: true,
            nextRunAt,
            createdAt: now,
          },
          select: REPORT_SELECT,
        }),
    });
    return toReport(row as unknown as ReportRow);
  } catch (error) {
    asFriendlyError(error);
  }
}

export type UpdateReportInput = {
  id: string;
  name?: string;
  cadence?: unknown;
  sendHour?: unknown;
  sendWeekday?: unknown;
  recipients?: unknown;
  format?: unknown;
  reason?: string;
};

export async function updateReport(input: UpdateReportInput, now: Date = new Date()): Promise<ScheduledReport> {
  const ctx = await requireScheduler();
  const existing = await requireOwned(input.id, ctx);

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = normaliseReportName(input.name);
  if (input.cadence !== undefined) data.cadence = normaliseCadence(input.cadence);
  if (input.sendHour !== undefined) data.sendHour = normaliseSendHour(input.sendHour);
  if (input.sendWeekday !== undefined) data.sendWeekday = normaliseSendWeekday(input.sendWeekday);
  if (input.recipients !== undefined) data.recipients = normaliseRecipients(input.recipients) as never;
  if (input.format !== undefined) data.format = normaliseFormat(input.format);

  if (Object.keys(data).length === 0) throw new ReportError("Nothing to change.");

  // Any change to the timing re-derives the next send. Leaving the old
  // `nextRunAt` would hold the report on yesterday's schedule until it fired
  // once, which is the sort of bug nobody notices for a month.
  const timingChanged =
    data.cadence !== undefined || data.sendHour !== undefined || data.sendWeekday !== undefined;
  if (timingChanged) {
    data.nextRunAt = computeNextRun(
      {
        cadence: (data.cadence as string) ?? existing.cadence,
        sendHour: (data.sendHour as number) ?? existing.sendHour,
        sendWeekday: (data.sendWeekday as number) ?? existing.sendWeekday,
        createdAt: existing.createdAt,
      },
      now,
    );
  }

  try {
    const row = await mutate({
      action: "report.update",
      entityType: "ScheduledReport",
      entityId: existing.id,
      reason: input.reason,
      before: {
        name: existing.name,
        cadence: existing.cadence,
        sendHour: existing.sendHour,
        sendWeekday: existing.sendWeekday,
        format: existing.format,
        recipients: existing.recipients,
        nextRunAt: existing.nextRunAt,
      },
      after: data,
      run: (tx) =>
        tx.scheduledReport.update({ where: { id: existing.id }, data: data as never, select: REPORT_SELECT }),
    });
    return toReport(row as unknown as ReportRow);
  } catch (error) {
    asFriendlyError(error);
  }
}

/**
 * Turn a report on or off.
 *
 * The reason is recorded when given but not demanded, on the same reading as
 * `setShared` in `saved-views.ts`: pausing and resuming are one click each and
 * fully reversible, so a mandatory sentence on a toggle buys friction rather
 * than safety. `deleteReport`, which is not reversible, does demand one.
 */
export async function setReportActive(input: {
  id: string;
  active: boolean;
  reason?: string;
}): Promise<ScheduledReport> {
  const active = input.active === true;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";

  const ctx = await requireScheduler();
  const existing = await requireOwned(input.id, ctx);

  if (existing.active === active) return existing;

  // A report that has been paused for a while is overdue the instant it is
  // switched back on; re-deriving the next send stops it firing immediately.
  const nextRunAt = active ? computeNextRun(existing, new Date()) : existing.nextRunAt;

  try {
    const row = await mutate({
      action: active ? "report.activate" : "report.pause",
      entityType: "ScheduledReport",
      entityId: existing.id,
      reason: reason || undefined,
      before: { active: existing.active, nextRunAt: existing.nextRunAt },
      after: { active, nextRunAt },
      metadata: { recipients: existing.recipients },
      run: (tx) =>
        tx.scheduledReport.update({
          where: { id: existing.id },
          // Clearing the error on activation: a stale failure from three weeks
          // ago next to an active report reads as a live problem.
          data: { active, nextRunAt, lastError: active ? null : existing.lastError },
          select: REPORT_SELECT,
        }),
    });
    return toReport(row as unknown as ReportRow);
  } catch (error) {
    asFriendlyError(error);
  }
}

export async function deleteReport(input: { id: string; reason: string }): Promise<void> {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 8) {
    throw new ReportError("Deleting a report is permanent. Write a reason of at least 8 characters.");
  }

  const ctx = await requireConfirmed("data.export", reason);
  const existing = await requireOwned(input.id, ctx);

  try {
    await mutate({
      action: "report.delete",
      entityType: "ScheduledReport",
      entityId: existing.id,
      reason,
      before: {
        name: existing.name,
        savedViewId: existing.savedViewId,
        cadence: existing.cadence,
        sendHour: existing.sendHour,
        sendWeekday: existing.sendWeekday,
        format: existing.format,
        recipients: existing.recipients,
        active: existing.active,
      },
      after: null,
      run: (tx) => tx.scheduledReport.delete({ where: { id: existing.id } }),
    });
  } catch (error) {
    asFriendlyError(error);
  }
}

/** This person's reports, newest schedule first. Optionally one view's only. */
export async function listReports(options: { savedViewId?: string } = {}): Promise<ScheduledReport[]> {
  const ctx = await getStaffContext();
  // Empty rather than a 404: this is a read called while rendering a surface
  // the person was already allowed to open, and a missing export capability
  // means "no reports to show you", not "this page does not exist".
  if (!ctx || !ctx.capabilities.has("data.export")) return [];

  return readOrEmpty(async () => {
    const rows = await prisma.scheduledReport.findMany({
      where: {
        staffId: ctx.staffId,
        ...(options.savedViewId ? { savedViewId: options.savedViewId } : {}),
      },
      select: REPORT_SELECT,
      orderBy: [{ active: "desc" }, { nextRunAt: "asc" }, { createdAt: "desc" }],
    });
    return (rows as unknown as ReportRow[]).map(toReport);
  }, []);
}

/**
 * Reports the scheduler should send now.
 *
 * Not exposed through `report-actions.ts`: this is the scheduler's read, and it
 * deliberately spans every staff member's reports, which no signed-in person
 * should be able to ask for.
 */
export async function dueReports(now: Date = new Date()): Promise<ScheduledReport[]> {
  return readOrEmpty(async () => {
    const rows = await prisma.scheduledReport.findMany({
      where: { active: true, nextRunAt: { not: null, lte: now } },
      select: REPORT_SELECT,
      orderBy: { nextRunAt: "asc" },
    });
    return (rows as unknown as ReportRow[]).map(toReport);
  }, []);
}

/**
 * Record a send and advance the schedule.
 *
 * Written directly rather than through `mutate()`: this is the scheduler's own
 * bookkeeping about a send, and `mutate()` exists to attribute a change to the
 * person who made it. There is no person here. Who set the schedule up, and
 * with what reason, is already on the `report.create` audit row; the send
 * itself is logged as an export by the runner, against the report's owner.
 */
export async function markReportRun(input: { id: string; error?: string | null }): Promise<Date | null> {
  const now = new Date();
  const row = await readOrEmpty(
    () =>
      prisma.scheduledReport.findUnique({
        where: { id: input.id },
        select: { cadence: true, sendHour: true, sendWeekday: true, createdAt: true },
      }),
    null,
  );
  if (!row) return null;

  const nextRunAt = computeNextRun(row, now);
  const lastError = typeof input.error === "string" && input.error.trim() ? input.error.trim().slice(0, 500) : null;

  await prisma.scheduledReport.update({
    where: { id: input.id },
    // `lastRunAt` advances even on failure: it answers "when was this last
    // attempted", and a report that has failed every night for a week looks
    // identical to one that never ran if only successes are recorded.
    data: { lastRunAt: now, lastError, nextRunAt },
  });
  return nextRunAt;
}
