import "server-only";

import { prisma } from "@/lib/db";

import { getStaffContext, isMissingTableError, requireConfirmed } from "./access";
import { EXPORT_APPROVAL_THRESHOLD, exportNeedsApproval, mutateAs, recordExport } from "./audit";
import { EXPORT_REQUEST_TTL_DAYS, toCsv } from "./export";
import { maskEmail } from "./masking";
import { NO_ROWS, scopeWhere, withScope } from "./scope";

/**
 * The logs console — one door, one row shape.
 *
 * Seven tables answer the same question in seven schemas: who did what, when,
 * and from where. Rendering seven bespoke tables would have meant seven filter
 * implementations, seven cap banners and seven CSV writers, so every surface is
 * normalised to `LogRow` here and the route renders one Ledger.
 *
 * Three rules this file exists to keep:
 *
 *   1. **A capped list says it is capped.** Every load returns the match count
 *      and the all-time count beside the rows, so "nothing here" can be told
 *      apart from "nothing in your window" — this console has shipped a
 *      truncated table that read as complete before.
 *   2. **Identities arrive masked.** These surfaces are readable with
 *      `logs.view` alone, deliberately a lower bar than `pii.reveal`, so an
 *      address never reaches a cell. Unmasking happens on the 360° view
 *      through the existing reveal path, where it is capped and logged.
 *   3. **A missing table is a sentence, not a 500.** Matched by error CODE
 *      (P2021/42P01, P2022/42703), never by message text.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

export type LogTone = "idle" | "info" | "ok" | "warn" | "danger";

/** One line of history, whichever table it came from. */
export type LogRow = {
  id: string;
  at: Date | null;
  /** Already masked. Never an address, never a raw credential. */
  who: string;
  /** The User id behind `who`, for the 360° link. Null when nobody is attached. */
  personId: string | null;
  what: string;
  /** The record a row is about, where a surface gives it its own column (reveals). */
  record?: string;
  detail: string | null;
  from: string | null;
  tone: LogTone;
};

export type LogSurfaceKey =
  | "activity"
  | "sign-ins"
  | "searches"
  | "visits"
  | "staff-work"
  | "exports"
  | "audit"
  | "reveals";

export type LogKindOption = { value: string; label: string; title?: string };

export type LogSurfaceMeta = {
  label: string;
  blurb: string;
  /** Column headers: "Who / What / Detail / From" means something different per surface. */
  headers: { who: string; what: string; detail: string; from: string };
  kindLabel: string;
  kinds: LogKindOption[];
  searchLabel: string;
  emptyTitle: string;
  emptyDetail: string;
  /** Said in the cap banner and on the export button: "412 sign-ins". */
  noun: string;
};

export const LOG_ROW_CAP = 200;

/** Windows offered on every surface. `null` days is all time. */
export const LOG_WINDOWS: Array<{ value: string; days: number | null; label: string }> = [
  { value: "1", days: 1, label: "24 hours" },
  { value: "7", days: 7, label: "7 days" },
  { value: "30", days: 30, label: "30 days" },
  { value: "90", days: 90, label: "90 days" },
  { value: "all", days: null, label: "All time" },
];

export const DEFAULT_WINDOW = "30";

/** The last row of a page, by its sort key: the next page is everything strictly older. */
export type LogCursor = { at: Date; id: string };

export type LogFilters = {
  window: string;
  days: number | null;
  q: string;
  kind: string;
  /** Rows older than this one. Absent: the newest page. */
  before?: LogCursor;
};

export type LogPage = {
  rows: LogRow[];
  /** Rows matching the filter, or null when the shape only allows an estimate. */
  matched: number | null;
  /** Rows in the table ignoring every filter, so an empty window is not read as an empty table. */
  allTime: number | null;
  capped: boolean;
  /** `before=` for the next older page, when there is one. */
  older?: string | null;
  notMigrated: boolean;
  error: string | null;
};

const AUDIT_GROUPS: Record<string, readonly string[]> = {
  money: ["payment", "payout", "refund", "invoice", "settlement", "package", "commission"],
  access: ["staff", "team", "role", "access", "account", "impersonate", "user"],
  content: ["blog", "page", "faq", "testimonial", "review", "asset", "seo", "menu"],
  data: ["export", "import", "bulk", "report", "queue"],
};

export const LOG_SURFACES: Record<LogSurfaceKey, LogSurfaceMeta> = {
  activity: {
    label: "Activity",
    blurb:
      "Every console page somebody opened, with the record they were looking at. This is the read trail: nothing changed, somebody looked.",
    headers: { who: "Who", what: "Opened", detail: "About", from: "From" },
    kindLabel: "Actor",
    kinds: [
      { value: "", label: "Anyone" },
      { value: "staff", label: "Staff", title: "Views attributed to a staff record." },
      {
        value: "anon",
        label: "Unattributed",
        title: "A view with no staff record — the cutover owner, or a signed-out request.",
      },
    ],
    searchLabel: "Path or record id",
    emptyTitle: "No console views recorded",
    emptyDetail:
      "A view is written when a page records one. The logs console records its own, so this fills from the moment somebody reads a log; other pages are added as they adopt it.",
    noun: "views",
  },
  "sign-ins": {
    label: "Sign-ins",
    blurb:
      "Sign-in, sign-out, lockout, impersonation and refusals. Separate from the audit trail because nothing changed — and it survives the user row being deleted.",
    headers: { who: "Who", what: "Event", detail: "Outcome", from: "From" },
    kindLabel: "Event",
    kinds: [
      { value: "", label: "All" },
      { value: "failed", label: "Failed", title: "Every attempt that did not succeed, whatever kind it was." },
      { value: "login", label: "Login" },
      { value: "logout", label: "Logout" },
      { value: "lockout", label: "Lockout", title: "Too many failures in a row; the account was locked." },
      { value: "denied", label: "Denied", title: "A request refused by the capability gate." },
      { value: "impersonate.start", label: "View-as start" },
      { value: "impersonate.end", label: "View-as end" },
      {
        value: "impersonate.request",
        label: "View-as page",
        title: "A dashboard page or action served while viewing as someone. Failed = a write that was refused.",
      },
      {
        value: "thread.read",
        label: "Thread read",
        title: "Somebody opened a conversation they are not a party to.",
      },
    ],
    searchLabel: "Email",
    emptyTitle: "No sign-in activity",
    emptyDetail:
      "Sign-ins, sign-outs and refusals land here as they happen. An empty window usually means nobody signed in during it.",
    noun: "events",
  },
  searches: {
    label: "Searches",
    blurb:
      "What people typed into the public site search, and how many results they got. A search with no results is a page that should exist.",
    headers: { who: "Who", what: "Searched for", detail: "Results", from: "Page" },
    kindLabel: "Results",
    kinds: [
      { value: "", label: "All" },
      { value: "zero", label: "No results", title: "The searches that found nothing — the SEO backlog." },
      { value: "hits", label: "Found something" },
    ],
    searchLabel: "Search term",
    emptyTitle: "Nothing searched for",
    emptyDetail:
      "The public site writes a row here for every search. An empty log means the search box has not been used in this window.",
    noun: "searches",
  },
  visits: {
    label: "Visits",
    blurb:
      "The same views as Activity, counted by page rather than listed one by one — which parts of the console are actually used, and which are dead weight.",
    headers: { who: "People", what: "Page", detail: "Views", from: "Last seen" },
    kindLabel: "Scope",
    kinds: [{ value: "", label: "Every page" }],
    searchLabel: "Path",
    emptyTitle: "No visits recorded",
    emptyDetail: "This counts the same rows the Activity surface lists, so it fills as pages record their views.",
    noun: "pages",
  },
  "staff-work": {
    label: "Staff work",
    blurb:
      "Work items as a history rather than a queue: what was assigned, who took it, and how it ended. The queue itself lives on the work desk.",
    headers: { who: "Assignee", what: "Work", detail: "Outcome", from: "Due" },
    kindLabel: "Status",
    kinds: [
      { value: "", label: "All" },
      { value: "open", label: "Open" },
      { value: "done", label: "Done" },
      { value: "blocked", label: "Blocked" },
      { value: "cancelled", label: "Cancelled" },
      { value: "help", label: "Needed help", title: "Items where somebody raised a problem." },
    ],
    searchLabel: "Title or subject id",
    emptyTitle: "No work items",
    emptyDetail:
      "Calls, follow-ups, documents and handovers appear here once the demand desk starts raising them.",
    noun: "items",
  },
  exports: {
    label: "Exports",
    blurb:
      "Every file that left the building, and who signed it off. The pending queue sits above the log: approving releases nothing, it only flips a status.",
    headers: { who: "Who", what: "Table", detail: "Rows", from: "Approved by" },
    kindLabel: "Kind",
    kinds: [
      { value: "", label: "All" },
      { value: "pii", label: "Personal data", title: "Exports that carried contact details." },
      { value: "approved", label: "Signed off", title: "Exports that went through an approval." },
    ],
    searchLabel: "Table name",
    emptyTitle: "Nothing has been exported",
    emptyDetail:
      "Every export writes a row here before the file is built, so an empty log means no data has left through the console.",
    noun: "exports",
  },
  audit: {
    label: "Audit",
    blurb:
      "Every change anybody made, written inside the same transaction as the change itself — so an unlogged mutation is impossible rather than merely discouraged.",
    headers: { who: "Who", what: "Action", detail: "Target", from: "From" },
    kindLabel: "Area",
    kinds: [
      { value: "", label: "Everything" },
      { value: "money", label: "Money", title: "Payments, payouts, refunds, invoices, settlements, packages." },
      { value: "access", label: "Access", title: "Staff, teams, roles, accounts, impersonation." },
      { value: "content", label: "Content", title: "Pages, blog, FAQs, reviews, assets, SEO." },
      { value: "data", label: "Data", title: "Exports, imports, bulk actions, reports." },
    ],
    searchLabel: "Action or record id",
    emptyTitle: "No changes recorded",
    emptyDetail: "Every mutation writes its row here. An empty window means nothing was changed in it.",
    noun: "changes",
  },
  // Rendered by its own page (/admin/logs/reveals/), which adds the daily-cap
  // rail; registered here for the filters, the cursor and the export path.
  reveals: {
    label: "Reveals",
    blurb:
      "Every time a masked contact detail was unmasked, by whom and why. Masking without a readable reveal log is theatre.",
    headers: { who: "Who", what: "Revealed", detail: "Reason", from: "From" },
    kindLabel: "Field",
    kinds: [{ value: "", label: "Everything" }],
    searchLabel: "Field, record or reason",
    emptyTitle: "Nothing revealed yet",
    emptyDetail:
      "Contact details are masked until someone reveals one with a written reason. When they do, it appears here.",
    noun: "reveals",
  },
};

export const LOG_SURFACE_ORDER: LogSurfaceKey[] = [
  "activity",
  "sign-ins",
  "searches",
  "visits",
  "staff-work",
  "exports",
  "audit",
];

/**
 * `Object.hasOwn`, not a truthiness check: `LOG_SURFACES["__proto__"]` returns
 * Object.prototype, which is truthy, and the key arrives from the URL.
 */
export function isLogSurface(value: string): value is LogSurfaceKey {
  return Object.hasOwn(LOG_SURFACES, value);
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/** Narrow whatever the URL carried. Anything unrecognised falls back to a default. */
export function parseLogFilters(
  params: Record<string, string | string[] | undefined>,
  surface?: LogSurfaceKey,
): LogFilters {
  const one = (key: string): string => {
    const value = params[key];
    return (typeof value === "string" ? value : "").trim();
  };

  const requested = one("window") || DEFAULT_WINDOW;
  const window = LOG_WINDOWS.find((entry) => entry.value === requested) ?? LOG_WINDOWS[2]!;

  const wanted = one("kind");
  const allowed = surface ? LOG_SURFACES[surface].kinds.map((kind) => kind.value) : [wanted];
  const kind = allowed.includes(wanted) ? wanted : "";

  const before = parseLogCursor(one("before"));
  return { window: window.value, days: window.days, q: one("q").slice(0, 120), kind, ...(before ? { before } : {}) };
}

/** `<ISO instant>~<id>`: createdAt and id, so rows sharing a millisecond are neither skipped nor repeated. */
export function logCursorToken(cursor: LogCursor): string {
  return `${cursor.at.toISOString()}~${cursor.id}`;
}

export function parseLogCursor(token: string): LogCursor | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~([A-Za-z0-9_-]{1,64})$/.exec(token);
  if (!match) return undefined;
  const at = new Date(match[1]!);
  return Number.isNaN(at.getTime()) ? undefined : { at, id: match[2]! };
}

/** The next page's cursor when this one came back full and more rows match behind it. */
function olderToken(rows: ReadonlyArray<{ id: string; createdAt: Date }>, take: number, matched: number): string | null {
  const last = rows[rows.length - 1];
  return rows.length >= take && matched > rows.length && last ? logCursorToken({ at: last.createdAt, id: last.id }) : null;
}

/** The href for a surface with one filter changed. Defaults are left out of the URL. */
export function logFilterHref(
  surface: LogSurfaceKey,
  filters: LogFilters,
  change: Partial<Pick<LogFilters, "window" | "q" | "kind">> = {},
): string {
  const next = { ...filters, ...change };
  const params = new URLSearchParams();
  if (next.window !== DEFAULT_WINDOW) params.set("window", next.window);
  if (next.kind) params.set("kind", next.kind);
  if (next.q) params.set("q", next.q);
  const query = params.toString();
  return `/admin/logs/${surface}/${query ? `?${query}` : ""}`;
}

/**
 * `now` is a parameter rather than a `Date.now()` read inside a component: the
 * clock is impure, and the automation log's summariser already sets the shape.
 */
function since(days: number | null, now: number = Date.now()): Date | null {
  return days === null ? null : new Date(now - days * 24 * 60 * 60 * 1000);
}

/**
 * The window, and the cursor when paging back: at or before the cursor's
 * instant, minus the rows at that instant whose id is not below it. `NOT`,
 * because the loaders already spend `OR` and `AND` on search.
 */
function windowWhere(days: number | null, before?: LogCursor): Record<string, unknown> {
  const from = since(days);
  if (!from && !before) return {};
  return {
    createdAt: { ...(from ? { gte: from } : {}), ...(before ? { lte: before.at } : {}) },
    ...(before ? { NOT: { createdAt: before.at, id: { gte: before.id } } } : {}),
  };
}

const contains = (q: string) => ({ contains: q, mode: "insensitive" as const });

/* -------------------------------------------------------------------------- */
/* People                                                                     */
/* -------------------------------------------------------------------------- */

type Person = { label: string; userId: string | null };

/**
 * Name an actor without printing an address.
 *
 * These surfaces are readable with `logs.view` alone — on purpose, so an
 * auditor who may NOT reveal a contact detail can still read the log. A staff
 * member with no first or last name has an email for a username, and printing
 * it here would hand that auditor the one thing the console masks everywhere
 * else, with no reveal and no reason recorded. The local part identifies the
 * person just as uniquely; the full id stays in the row for forensics.
 */
function personLabel(name: string): string {
  const at = name.indexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

function nameOf(user: { username: string; firstName?: string | null; lastName?: string | null }): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return personLabel(full || user.username);
}

/**
 * Resolve staff ids and user ids to names in two queries rather than a join:
 * ActivityLog, AccessLog and RevealLog all carry loose ids (they outlive the
 * row they point at, and hold `env:` ids during the cutover), so there is no
 * relation to include.
 */
async function resolvePeople(
  staffIds: readonly string[],
  userIds: readonly string[],
): Promise<{ byStaff: Map<string, Person>; byUser: Map<string, Person> }> {
  const realStaff = [...new Set(staffIds.filter((id) => id && !id.startsWith("env:")))];
  const realUsers = [...new Set(userIds.filter((id) => id && !id.startsWith("env:")))];

  const [staff, users] = await Promise.all([
    realStaff.length
      ? prisma.staffMember.findMany({
          where: { id: { in: realStaff } },
          // Named columns: a blanket select on User carries a passwordHash.
          select: { id: true, user: { select: { id: true, username: true, firstName: true, lastName: true } } },
        })
      : Promise.resolve([]),
    realUsers.length
      ? prisma.user.findMany({
          where: { id: { in: realUsers } },
          select: { id: true, username: true, firstName: true, lastName: true },
        })
      : Promise.resolve([]),
  ]);

  return {
    byStaff: new Map(staff.map((m) => [m.id, { label: nameOf(m.user), userId: m.user.id }])),
    byUser: new Map(users.map((u) => [u.id, { label: nameOf(u), userId: u.id }])),
  };
}

/** Prisma P2022 / Postgres 42703 — a column the migration has not added yet. */
function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2022" || code === "42703") return true;
  const meta = (error as { meta?: { code?: unknown } }).meta;
  if (meta && (meta.code === "42703" || meta.code === "P2022")) return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingColumnError(cause));
}

/** The pre-migration window, by code. Never by message text. */
export function isNotMigrated(error: unknown): boolean {
  return isMissingTableError(error) || isMissingColumnError(error);
}

/* -------------------------------------------------------------------------- */
/* Loading a surface                                                          */
/* -------------------------------------------------------------------------- */

const EMPTY: LogPage = {
  rows: [],
  matched: 0,
  allTime: 0,
  capped: false,
  notMigrated: false,
  error: null,
};

/**
 * One surface, filtered, capped and counted.
 *
 * `take` is a parameter so the export path can ask the same question for more
 * rows without a second query implementation — the alternative was a parallel
 * set of export queries that could drift from what the table shows, which is
 * how an export ends up disagreeing with the screen it came from.
 */
export async function loadLogSurface(
  surface: LogSurfaceKey,
  filters: LogFilters,
  take: number = LOG_ROW_CAP,
): Promise<LogPage> {
  try {
    switch (surface) {
      case "activity":
        return await loadActivity(filters, take);
      case "sign-ins":
        return await loadSignIns(filters, take);
      case "searches":
        return await loadSearches(filters, take);
      case "visits":
        return await loadVisits(filters, take);
      case "staff-work":
        return await loadStaffWork(filters, take);
      case "exports":
        return await loadExports(filters, take);
      case "audit":
        return await loadAudit(filters, take);
      case "reveals":
        return await loadReveals(filters, take);
    }
  } catch (error) {
    if (isNotMigrated(error)) return { ...EMPTY, matched: null, allTime: null, notMigrated: true };
    return {
      ...EMPTY,
      matched: null,
      allTime: null,
      error: error instanceof Error ? error.message : "Could not read this log.",
    };
  }
}

async function loadActivity(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.kind === "staff" ? { staffId: { not: null } } : {}),
    ...(filters.kind === "anon" ? { staffId: null } : {}),
    ...(filters.q
      ? { OR: [{ path: contains(filters.q) }, { entityId: contains(filters.q) }, { entityType: contains(filters.q) }] }
      : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.activityLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }),
    prisma.activityLog.count({ where }),
    prisma.activityLog.count(),
  ]);

  const people = await resolvePeople(
    rows.map((row) => row.staffId ?? ""),
    rows.map((row) => row.userId ?? ""),
  );

  return {
    rows: rows.map((row) => {
      const person =
        (row.staffId ? people.byStaff.get(row.staffId) : null) ??
        (row.userId ? people.byUser.get(row.userId) : null) ??
        null;
      return {
        id: row.id,
        at: row.createdAt,
        who: person?.label ?? "Unattributed",
        personId: person?.userId ?? null,
        what: row.path,
        detail: row.entityType
          ? `${row.entityType}${row.entityId ? ` · ${row.entityId.slice(0, 12)}` : ""}`
          : row.durationMs != null
            ? `${row.durationMs}ms`
            : null,
        from: row.ipAddress,
        tone: "idle" as const,
      };
    }),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

const FAILED_TONE: Record<string, LogTone> = {
  login: "ok",
  logout: "idle",
  lockout: "danger",
  denied: "warn",
  "impersonate.start": "warn",
  "impersonate.end": "info",
  "impersonate.request": "warn",
  "thread.read": "info",
};

async function loadSignIns(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.kind === "failed" ? { outcome: "failed" } : filters.kind ? { kind: filters.kind } : {}),
    ...(filters.q ? { email: contains(filters.q) } : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.accessLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }),
    prisma.accessLog.count({ where }),
    prisma.accessLog.count(),
  ]);

  const people = await resolvePeople(
    [],
    rows.map((row) => row.userId ?? ""),
  );

  return {
    rows: rows.map((row) => {
      const person = row.userId ? (people.byUser.get(row.userId) ?? null) : null;
      return {
        id: row.id,
        at: row.createdAt,
        // The address is masked even here: a failed sign-in records whatever
        // was typed into the box, which is sometimes a real address belonging
        // to somebody who never had an account.
        who: person?.label ?? maskEmail(row.email),
        personId: person?.userId ?? null,
        what: row.kind,
        detail: row.outcome,
        from: row.ipAddress,
        tone: row.outcome === "failed" ? "danger" : (FAILED_TONE[row.kind] ?? "idle"),
      };
    }),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

async function loadSearches(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.kind === "zero" ? { resultCount: 0 } : {}),
    ...(filters.kind === "hits" ? { resultCount: { gt: 0 } } : {}),
    ...(filters.q ? { normalised: contains(filters.q.toLowerCase()) } : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.searchLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }),
    prisma.searchLog.count({ where }),
    prisma.searchLog.count(),
  ]);

  const people = await resolvePeople(
    [],
    rows.map((row) => row.userId ?? ""),
  );

  return {
    rows: rows.map((row) => {
      const person = row.userId ? (people.byUser.get(row.userId) ?? null) : null;
      return {
        id: row.id,
        at: row.createdAt,
        who: person?.label ?? "Public visitor",
        personId: person?.userId ?? null,
        what: row.term,
        detail: [
          row.resultCount === 0 ? "no results" : `${row.resultCount} results`,
          row.city,
          row.curriculum,
        ]
          .filter(Boolean)
          .join(" · "),
        from: row.sourcePage,
        tone: row.resultCount === 0 ? "warn" : "idle",
      };
    }),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

/**
 * Visits are the same rows as Activity, folded by path.
 *
 * `matched` is null on purpose: counting the distinct paths behind the cap
 * would need its own scan, and a number that is only sometimes the truth is
 * worse than none — the banner says "the N busiest" rather than claiming a
 * total it has not measured.
 */
async function loadVisits(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.q ? { path: contains(filters.q) } : {}),
  };

  const [groups, allTime] = await Promise.all([
    prisma.activityLog.groupBy({
      by: ["path"],
      where,
      _count: { _all: true },
      _max: { createdAt: true },
      orderBy: { _count: { path: "desc" } },
      // One more than the cap, so "there are more" is measured rather than guessed.
      take: take + 1,
    }),
    prisma.activityLog.count(),
  ]);

  const capped = groups.length > take;
  const visible = capped ? groups.slice(0, take) : groups;

  // How many distinct people hit each path. One query, folded in memory: the
  // alternative is a groupBy per row.
  const byPath = new Map<string, Set<string>>();
  if (visible.length) {
    const viewers = await prisma.activityLog.findMany({
      where: { ...where, path: { in: visible.map((group) => group.path) } },
      select: { path: true, staffId: true, userId: true },
      take: 5_000,
    });
    for (const viewer of viewers) {
      const set = byPath.get(viewer.path) ?? new Set<string>();
      set.add(viewer.staffId ?? viewer.userId ?? "anonymous");
      byPath.set(viewer.path, set);
    }
  }

  return {
    rows: visible.map((group) => ({
      id: group.path,
      at: group._max.createdAt ?? null,
      who: `${byPath.get(group.path)?.size ?? 0}`,
      personId: null,
      what: group.path,
      detail: `${group._count._all}`,
      from: null,
      tone: "idle" as const,
    })),
    matched: capped ? null : visible.length,
    allTime,
    capped,
    notMigrated: false,
    error: null,
  };
}

const WORK_TONE: Record<string, LogTone> = {
  open: "info",
  done: "ok",
  blocked: "danger",
  cancelled: "idle",
};

/**
 * The work items the signed-in person may see: work is an owned record, so an
 * "own" or "team" reach narrows this log like it narrows the queue. Signed-out
 * never gets this far; it fails closed all the same.
 */
async function workReach(): Promise<Record<string, unknown> | null> {
  const ctx = await getStaffContext();
  return ctx ? scopeWhere(ctx, "work") : NO_ROWS;
}

async function loadStaffWork(filters: LogFilters, take: number): Promise<LogPage> {
  const reach = await workReach();
  const where: Record<string, unknown> = withScope(
    {
      ...windowWhere(filters.days, filters.before),
      ...(filters.kind === "help" ? { needsHelp: true } : filters.kind ? { status: filters.kind } : {}),
      ...(filters.q
        ? { OR: [{ title: contains(filters.q) }, { subjectId: contains(filters.q) }, { type: contains(filters.q) }] }
        : {}),
    },
    reach,
  );

  const [rows, matched, allTime] = await Promise.all([
    prisma.workItem.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        type: true,
        title: true,
        status: true,
        outcome: true,
        dueAt: true,
        needsHelp: true,
        completedAt: true,
        createdAt: true,
        assignee: { select: { user: { select: { id: true, username: true, firstName: true, lastName: true } } } },
      },
    }),
    prisma.workItem.count({ where }),
    prisma.workItem.count({ where: withScope({}, reach) }),
  ]);

  return {
    rows: rows.map((row) => ({
      id: row.id,
      at: row.completedAt ?? row.createdAt,
      who: row.assignee ? nameOf(row.assignee.user) : "Unassigned",
      personId: row.assignee?.user.id ?? null,
      what: `${row.type} · ${row.title}`,
      detail: [row.status, row.outcome, row.needsHelp ? "needed help" : null].filter(Boolean).join(" · "),
      from: row.dueAt ? row.dueAt.toISOString().slice(0, 10) : null,
      tone: row.needsHelp && row.status === "open" ? "warn" : (WORK_TONE[row.status] ?? "idle"),
    })),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

async function loadExports(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.kind === "pii" ? { containsPii: true } : {}),
    ...(filters.kind === "approved" ? { approvedById: { not: null } } : {}),
    ...(filters.q ? { surface: contains(filters.q) } : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.exportLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }),
    prisma.exportLog.count({ where }),
    prisma.exportLog.count(),
  ]);

  const people = await resolvePeople(
    rows.flatMap((row) => [row.staffId, row.approvedById ?? ""]),
    [],
  );

  return {
    rows: rows.map((row) => {
      const person = people.byStaff.get(row.staffId) ?? null;
      const approver = row.approvedById ? (people.byStaff.get(row.approvedById) ?? null) : null;
      return {
        id: row.id,
        at: row.createdAt,
        who: person?.label ?? row.staffId,
        personId: person?.userId ?? null,
        what: row.surface,
        detail: `${row.rowCount} rows${row.containsPii ? " · personal data" : ""}`,
        from: approver?.label ?? (row.approvedById ? "signed off" : null),
        tone: row.containsPii ? "warn" : "idle",
      };
    }),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

async function loadAudit(filters: LogFilters, take: number): Promise<LogPage> {
  const prefixes = AUDIT_GROUPS[filters.kind];
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(prefixes ? { OR: prefixes.map((prefix) => ({ action: { startsWith: `${prefix}.` } })) } : {}),
    ...(filters.q
      ? {
          AND: [
            {
              OR: [
                { action: contains(filters.q) },
                { entityType: contains(filters.q) },
                { entityId: contains(filters.q) },
              ],
            },
          ],
        }
      : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      // Never a blanket select: the actor's User row carries a passwordHash,
      // and beforeJson/afterJson are a second copy of whatever changed —
      // sometimes a lead's contact details, on a page `logs.view` alone opens.
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        ipAddress: true,
        createdAt: true,
        actor: { select: { id: true, username: true, firstName: true, lastName: true } },
      },
    }),
    prisma.auditLog.count({ where }),
    prisma.auditLog.count(),
  ]);

  return {
    rows: rows.map((row) => ({
      id: row.id,
      at: row.createdAt,
      who: row.actor ? nameOf(row.actor) : "System",
      personId: row.actor?.id ?? null,
      what: row.action,
      detail: row.entityId ? `${row.entityType} · ${row.entityId.slice(0, 12)}` : row.entityType,
      from: row.ipAddress,
      tone: row.action.includes("delete") || row.action.includes("refund") ? "warn" : "idle",
    })),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

async function loadReveals(filters: LogFilters, take: number): Promise<LogPage> {
  const where: Record<string, unknown> = {
    ...windowWhere(filters.days, filters.before),
    ...(filters.q
      ? {
          OR: [
            { field: contains(filters.q) },
            { subjectType: contains(filters.q) },
            { subjectId: contains(filters.q) },
            { reason: contains(filters.q) },
          ],
        }
      : {}),
  };

  const [rows, matched, allTime] = await Promise.all([
    prisma.revealLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }),
    prisma.revealLog.count({ where }),
    prisma.revealLog.count(),
  ]);

  const people = await resolvePeople(
    rows.map((row) => row.staffId),
    [],
  );

  return {
    rows: rows.map((row) => {
      const person = people.byStaff.get(row.staffId) ?? null;
      return {
        id: row.id,
        at: row.createdAt,
        who:
          person?.label ??
          (row.staffId.startsWith("env:") ? `${personLabel(row.staffId.slice(4))} (env owner)` : row.staffId),
        personId: person?.userId ?? null,
        what: `${row.field} on ${row.subjectType}`,
        record: row.subjectId,
        detail: row.reason,
        from: row.ipAddress,
        tone: "idle" as const,
      };
    }),
    matched,
    allTime,
    capped: rows.length >= take && matched > rows.length,
    older: olderToken(rows, take, matched),
    notMigrated: false,
    error: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                   */
/* -------------------------------------------------------------------------- */

export type OverviewLine = {
  surface: LogSurfaceKey;
  label: string;
  blurb: string;
  /** Null when the table is not on this environment yet. */
  count: number | null;
};

export type LogsOverview = {
  days: number;
  lines: OverviewLine[];
  failedSignIns: number | null;
  reveals: number | null;
  pendingExports: number | null;
  automationFailures: number | null;
};

/** `null` rather than 0 when the table is missing: 0 is a claim, null is the truth. */
async function countOr(run: () => Promise<number>): Promise<number | null> {
  try {
    return await run();
  } catch (error) {
    if (isNotMigrated(error)) return null;
    throw error;
  }
}

export async function loadLogsOverview(days = 7, now: number = Date.now()): Promise<LogsOverview> {
  const gte = new Date(now - days * 24 * 60 * 60 * 1000);
  const when = { createdAt: { gte } };
  const reach = await workReach();

  const [activity, signIns, searches, work, exports, audit, failedSignIns, reveals, pending, automation] =
    await Promise.all([
      countOr(() => prisma.activityLog.count({ where: when })),
      countOr(() => prisma.accessLog.count({ where: when })),
      countOr(() => prisma.searchLog.count({ where: when })),
      countOr(() => prisma.workItem.count({ where: withScope(when, reach) })),
      countOr(() => prisma.exportLog.count({ where: when })),
      countOr(() => prisma.auditLog.count({ where: when })),
      countOr(() => prisma.accessLog.count({ where: { ...when, outcome: "failed" } })),
      countOr(() => prisma.revealLog.count({ where: when })),
      countOr(() => prisma.exportRequest.count({ where: { status: "pending" } })),
      countOr(() => prisma.automationRun.count({ where: { status: "failed", startedAt: { gte } } })),
    ]);

  const counts: Record<LogSurfaceKey, number | null> = {
    activity,
    "sign-ins": signIns,
    searches,
    visits: activity,
    "staff-work": work,
    exports,
    audit,
    reveals,
  };

  return {
    days,
    lines: LOG_SURFACE_ORDER.map((surface) => ({
      surface,
      label: LOG_SURFACES[surface].label,
      blurb: LOG_SURFACES[surface].blurb,
      count: counts[surface],
    })),
    failedSignIns,
    reveals,
    pendingExports: pending,
    automationFailures: automation,
  };
}

/* -------------------------------------------------------------------------- */
/* One person, everything                                                     */
/* -------------------------------------------------------------------------- */

export type PersonStrand = {
  key: string;
  label: string;
  /** What this strand is, said plainly — this view is read by people who will act on it. */
  blurb: string;
  rows: LogRow[];
  total: number | null;
  capped: boolean;
  notMigrated: boolean;
};

export type Person360 = {
  userId: string;
  staffId: string | null;
  name: string;
  username: string;
  /** Masked. The real value needs `pii.reveal`, a reason, and leaves a log row. */
  maskedEmail: string;
  hasEmail: boolean;
  role: string | null;
  level: string | null;
  joinedAt: Date | null;
  strands: PersonStrand[];
};

export const PERSON_STRAND_CAP = 25;

/**
 * Everything the console knows about one human, in one place.
 *
 * The most dangerous page in the console, and built that way on purpose: an
 * aggregation nobody can assemble by hand is exactly the thing an investigation
 * needs and exactly the thing that should leave a trace. So the email is
 * masked (unmasking goes through the existing reveal path — capped, reasoned,
 * logged), every strand is capped and says so, and the page itself records a
 * view against the subject.
 */
export async function loadPerson360(userId: string): Promise<Person360 | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    // Named columns: User carries a passwordHash.
    select: {
      id: true,
      username: true,
      firstName: true,
      lastName: true,
      email: true,
      createdAt: true,
      roles: { select: { role: { select: { name: true } } } },
      staffMember: { select: { id: true, level: true } },
    },
  });
  if (!user) return null;

  const staffId = user.staffMember?.id ?? null;
  const take = PERSON_STRAND_CAP;

  const strand = async (
    key: string,
    label: string,
    blurb: string,
    run: () => Promise<{ rows: LogRow[]; total: number }>,
  ): Promise<PersonStrand> => {
    try {
      const { rows, total } = await run();
      return { key, label, blurb, rows, total, capped: total > rows.length, notMigrated: false };
    } catch (error) {
      if (isNotMigrated(error)) {
        return { key, label, blurb, rows: [], total: null, capped: false, notMigrated: true };
      }
      throw error;
    }
  };

  const name = nameOf(user);

  const strands = await Promise.all([
    strand("sign-ins", "Sign-ins", "Every sign-in, sign-out, lockout and refusal under this account.", async () => {
      const where = {
        OR: [{ userId: user.id }, ...(user.email ? [{ email: user.email }] : [])],
      };
      const [rows, total] = await Promise.all([
        prisma.accessLog.findMany({ where, orderBy: { createdAt: "desc" }, take }),
        prisma.accessLog.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.createdAt,
          who: name,
          personId: user.id,
          what: row.kind,
          detail: row.outcome,
          from: row.ipAddress,
          tone: row.outcome === "failed" ? ("danger" as const) : ("idle" as const),
        })),
      };
    }),

    strand("activity", "Pages opened", "Console pages this person opened, newest first.", async () => {
      const where = { OR: [{ userId: user.id }, ...(staffId ? [{ staffId }] : [])] };
      const [rows, total] = await Promise.all([
        prisma.activityLog.findMany({ where, orderBy: { createdAt: "desc" }, take }),
        prisma.activityLog.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.createdAt,
          who: name,
          personId: user.id,
          what: row.path,
          detail: row.entityType ? `${row.entityType}${row.entityId ? ` · ${row.entityId.slice(0, 12)}` : ""}` : null,
          from: row.ipAddress,
          tone: "idle" as const,
        })),
      };
    }),

    strand("audit", "Changes made", "Every mutation attributed to this person.", async () => {
      const where = { actorId: user.id };
      const [rows, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take,
          select: {
            id: true,
            action: true,
            entityType: true,
            entityId: true,
            ipAddress: true,
            createdAt: true,
          },
        }),
        prisma.auditLog.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.createdAt,
          who: name,
          personId: user.id,
          what: row.action,
          detail: row.entityId ? `${row.entityType} · ${row.entityId.slice(0, 12)}` : row.entityType,
          from: row.ipAddress,
          tone: "idle" as const,
        })),
      };
    }),

    strand("reveals", "Contact details revealed", "Masked values this person unmasked, and the reason given.", async () => {
      if (!staffId) return { rows: [], total: 0 };
      const where = { staffId };
      const [rows, total] = await Promise.all([
        prisma.revealLog.findMany({ where, orderBy: { createdAt: "desc" }, take }),
        prisma.revealLog.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.createdAt,
          who: name,
          personId: user.id,
          what: `${row.field} on ${row.subjectType}`,
          detail: row.reason,
          from: row.ipAddress,
          tone: "warn" as const,
        })),
      };
    }),

    strand("exports", "Data exported", "Files this person took out of the console.", async () => {
      if (!staffId) return { rows: [], total: 0 };
      const where = { staffId };
      const [rows, total] = await Promise.all([
        prisma.exportLog.findMany({ where, orderBy: { createdAt: "desc" }, take }),
        prisma.exportLog.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.createdAt,
          who: name,
          personId: user.id,
          what: row.surface,
          detail: `${row.rowCount} rows${row.containsPii ? " · personal data" : ""}`,
          from: row.approvedById ? "signed off" : null,
          tone: row.containsPii ? ("warn" as const) : ("idle" as const),
        })),
      };
    }),

    strand("work", "Work assigned", "Work items this person holds or has closed.", async () => {
      if (!staffId) return { rows: [], total: 0 };
      // Only the items the viewer's own reach covers, as on the queue itself.
      const where = withScope({ assigneeId: staffId }, await workReach());
      const [rows, total] = await Promise.all([
        prisma.workItem.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take,
          select: {
            id: true,
            type: true,
            title: true,
            status: true,
            outcome: true,
            dueAt: true,
            completedAt: true,
            createdAt: true,
          },
        }),
        prisma.workItem.count({ where }),
      ]);
      return {
        total,
        rows: rows.map((row) => ({
          id: row.id,
          at: row.completedAt ?? row.createdAt,
          who: name,
          personId: user.id,
          what: `${row.type} · ${row.title}`,
          detail: [row.status, row.outcome].filter(Boolean).join(" · "),
          from: row.dueAt ? row.dueAt.toISOString().slice(0, 10) : null,
          tone: WORK_TONE[row.status] ?? "idle",
        })),
      };
    }),
  ]);

  return {
    userId: user.id,
    staffId,
    name,
    username: personLabel(user.username),
    maskedEmail: maskEmail(user.email),
    hasEmail: Boolean(user.email),
    role: user.roles.map((assignment) => assignment.role.name).join(", ") || null,
    level: user.staffMember?.level ?? null,
    joinedAt: user.createdAt ?? null,
    strands,
  };
}

/* -------------------------------------------------------------------------- */
/* Export                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * A logs export is prefixed so it can never be mistaken for one of the four
 * data surfaces in `EXPORT_SURFACES`, whose shape and fulfilment path are
 * different.
 */
export const LOG_EXPORT_PREFIX = "logs:";

export const LOG_EXPORT_COLUMNS = [
  { key: "at", label: "When" },
  { key: "who", label: "Who" },
  { key: "what", label: "What" },
  { key: "detail", label: "Detail" },
  { key: "from", label: "From" },
] as const;

export type LogExportResult =
  | { ok: true; immediate: true; filename: string; csv: string; rowCount: number }
  | { ok: true; immediate: false; requestId: string; rowCount: number }
  | { ok: false; error: string };

function csvOf(rows: LogRow[]): string {
  return toCsv(
    rows.map((row) => ({
      at: row.at ? row.at.toISOString() : "",
      who: row.who,
      what: row.record ? `${row.what} · ${row.record}` : row.what,
      detail: row.detail ?? "",
      from: row.from ?? "",
    })),
    [...LOG_EXPORT_COLUMNS],
  );
}

function filenameOf(surface: LogSurfaceKey, now: Date): string {
  return `logs-${surface}-${now.toISOString().slice(0, 10)}.csv`;
}

/**
 * The gate, not a courtesy.
 *
 * Only `logs.view` makes these rows visible at all, so an export of them needs
 * it too — `data.export` alone is not a way in through the side door. The row
 * count is recounted here from the server's own query, so a client cannot talk
 * its way under the threshold, and above it nothing is built: a request row is
 * raised for an owner or a lead to decide.
 *
 * Personal data is already masked by `loadLogSurface`, which is why
 * `containsPii` is false: the file carries exactly what the screen showed. Were
 * that ever to change, this flag has to change with it, because it is what
 * makes the gate ignore size.
 */
export async function requestLogExport(input: {
  surface: LogSurfaceKey;
  filters: LogFilters;
  reason: string;
  now?: Date;
}): Promise<LogExportResult> {
  const ctx = await requireConfirmed("data.export", input.reason);
  // 404-equivalent: someone who cannot read the logs learns nothing about them.
  if (!ctx.capabilities.has("logs.view")) return { ok: false, error: "Not found." };

  const now = input.now ?? new Date();
  const page = await loadLogSurface(input.surface, input.filters, EXPORT_APPROVAL_THRESHOLD);
  if (page.notMigrated) return { ok: false, error: "That log is not on this environment yet." };
  if (page.error) return { ok: false, error: page.error };

  const rowCount = page.matched ?? page.rows.length;

  if (!exportNeedsApproval(rowCount, false)) {
    await recordExport({
      surface: `${LOG_EXPORT_PREFIX}${input.surface}`,
      rowCount: page.rows.length,
      containsPii: false,
      filters: { ...input.filters },
    });
    return {
      ok: true,
      immediate: true,
      filename: filenameOf(input.surface, now),
      csv: csvOf(page.rows),
      rowCount: page.rows.length,
    };
  }

  // ExportRequest.staffId is a foreign key to StaffMember, and the cutover
  // owner signs in with an `env:` id that has no row. An explanation beats a
  // constraint error nobody can act on.
  if (ctx.staffId.startsWith("env:")) {
    return {
      ok: false,
      error:
        "An export this size needs sign-off, which has to be attributed to a staff record. Your sign-in does not have one yet — add yourself under Access, or narrow the window.",
    };
  }

  const expiresAt = new Date(now.getTime() + EXPORT_REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000);
  const created = await mutateAs(ctx, {
    action: "export.request",
    entityType: "ExportRequest",
    reason: input.reason,
    metadata: { surface: `${LOG_EXPORT_PREFIX}${input.surface}`, rowCount, filters: { ...input.filters } },
    run: (tx) =>
      tx.exportRequest.create({
        data: {
          staffId: ctx.staffId,
          surface: `${LOG_EXPORT_PREFIX}${input.surface}`,
          filters: { ...input.filters } as never,
          columns: LOG_EXPORT_COLUMNS.map((column) => column.key) as never,
          rowCount,
          containsPii: false,
          format: "csv",
          reason: input.reason.trim(),
          status: "pending",
          expiresAt,
        },
        select: { id: true },
      }),
  });

  return { ok: true, immediate: false, requestId: created.id, rowCount };
}

/** How big a logs export may be before it needs sign-off. */
export const LOG_EXPORT_THRESHOLD = EXPORT_APPROVAL_THRESHOLD;

/**
 * Redeem an approved logs export, once.
 *
 * The claim is a compare-and-swap in the `where` rather than a check around it,
 * so two tabs cannot both win it, and the ExportLog row is written before the
 * body is built: an export logged but never delivered is acceptable, one
 * delivered but not logged is the failure this mechanism exists to prevent.
 */
export async function fulfilLogExport(input: {
  id: string;
  now?: Date;
}): Promise<{ ok: true; filename: string; csv: string; rowCount: number } | { ok: false; error: string }> {
  const notThere = { ok: false, error: "Not found." } as const;
  const now = input.now ?? new Date();

  const ctx = await getStaffContext();
  if (!ctx || !ctx.capabilities.has("data.export") || !ctx.capabilities.has("logs.view")) return notThere;

  const request = await prisma.exportRequest.findUnique({ where: { id: input.id } });
  if (!request) return notThere;
  // Only the requester redeems: the approval was for their stated purpose.
  if (request.staffId !== ctx.staffId) return notThere;
  if (!request.surface.startsWith(LOG_EXPORT_PREFIX)) return notThere;

  const surface = request.surface.slice(LOG_EXPORT_PREFIX.length);
  if (!isLogSurface(surface)) return notThere;

  if (request.status !== "approved") {
    return {
      ok: false,
      error:
        request.status === "fulfilled"
          ? "That export has already been downloaded. Ask for it again if you still need it."
          : `That export is ${request.status}, so there is nothing to download yet.`,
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
      metadata: { surface: request.surface },
      run: (tx) =>
        tx.exportRequest.updateMany({
          where: { id: request.id, status: "approved" },
          data: { status: "expired" },
        }),
    });
    return { ok: false, error: "That approval lapsed. Ask for the export again." };
  }

  const claimed = await mutateAs(ctx, {
    action: "export.fulfil",
    entityType: "ExportRequest",
    entityId: request.id,
    reason: request.reason,
    before: { status: request.status },
    after: { status: "fulfilled" },
    metadata: { surface: request.surface, rowCount: request.rowCount, approvedById: request.decidedById },
    run: (tx) =>
      tx.exportRequest.updateMany({
        where: { id: request.id, status: "approved" },
        data: { status: "fulfilled", fulfilledAt: now },
      }),
  });
  if (claimed.count !== 1) {
    return { ok: false, error: "That export has already been downloaded. Ask for it again if you still need it." };
  }

  await recordExport({
    surface: request.surface,
    rowCount: request.rowCount,
    containsPii: false,
    filters: (request.filters ?? {}) as Record<string, unknown>,
    approvedById: request.decidedById,
  });

  const stored = (request.filters ?? {}) as Record<string, string | string[] | undefined>;
  const filters = parseLogFilters(stored, surface);
  const page = await loadLogSurface(surface, filters, Math.max(1, Math.min(request.rowCount, 50_000)));

  return {
    ok: true,
    filename: filenameOf(surface, now),
    csv: csvOf(page.rows),
    rowCount: page.rows.length,
  };
}
