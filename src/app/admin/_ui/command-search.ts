/**
 * Scoring and shapes for the command palette. Pure — no imports that run — so
 * the same code ranks results in the route handler and in the browser, and is
 * unit-testable without a DOM or a database.
 *
 * Three kinds of result: a destination (a page), a record (a person) and an
 * action (a verb). Destinations and actions are ranked by label; records are
 * ranked by how exactly the query identifies the person, because a pasted
 * phone number or address is an identifier, not a search term.
 */

import type { Capability } from "../_lib/capabilities";

/** Nothing may return more than this per group, server or client. */
export const MAX_GROUP_RESULTS = 8;

/** Below this, a query is too short to be worth a record lookup. */
export const MIN_RECORD_QUERY = 2;

/**
 * A pasted essay is not a search — long enough for a full address and a name.
 *
 * Shared rather than enforced only server-side: the client matches the query a
 * response was for against the one in the box, and if only one of the two
 * truncated, a long query would never produce a match and the palette would
 * read "Searching…" forever.
 */
export const MAX_QUERY_LENGTH = 120;

/**
 * Truncate, then trim — in that order, because the other order is not
 * idempotent: trimming first and cutting at 120 can leave a trailing space
 * that the next pass removes, so the client's query and the route's echo of it
 * would differ by one character and never compare equal.
 */
export function normaliseQuery(raw: string | null | undefined): string {
  return String(raw ?? "")
    .slice(0, MAX_QUERY_LENGTH)
    .trim();
}

/**
 * Scoring for the command palette. Pure, so it is unit-testable without a DOM.
 *
 * Higher is better; 0 means "no match, hide it". The ordering it encodes:
 *   exact label  >  label prefix  >  word prefix  >  label substring
 *   >  keyword/group hit  >  subsequence (fuzzy)
 */
export function scoreCommand(
  query: string,
  label: string,
  keywords?: string,
  group?: string,
): number {
  const q = query.trim().toLowerCase();
  // An empty query lists everything in its natural order.
  if (!q) return 1;

  const name = label.toLowerCase();
  const haystack = `${name} ${(keywords ?? "").toLowerCase()} ${(group ?? "").toLowerCase()}`;

  if (name === q) return 1000;
  if (name.startsWith(q)) return 900 - name.length;

  // Match at the start of any word in the label: "job app" → "Job applications".
  const words = name.split(/\s+/);
  if (words.some((word) => word.startsWith(q))) return 800 - name.length;

  if (name.includes(q)) return 700 - name.length;

  // Every whitespace-separated term must appear somewhere searchable.
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length > 1 && terms.every((term) => haystack.includes(term))) return 650;

  if (haystack.includes(q)) return 600 - name.length;

  if (isSubsequence(q, name)) return 400 - name.length;

  return 0;
}

/** "tsp" matches "Tutor signups" — characters in order, gaps allowed. */
function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Label ranking, shared by destinations and actions                          */
/* -------------------------------------------------------------------------- */

export type Labelled = { label: string; keywords?: string; group?: string };

/**
 * Rank anything with a label, dropping non-matches.
 *
 * Extracted because the route handler and the palette must agree on the order:
 * the palette shows a locally ranked list of destinations while the request is
 * in flight, and a different tie-break there would make the list jump when the
 * response lands.
 */
export function rankByLabel<T extends Labelled>(
  query: string,
  items: readonly T[],
  limit?: number,
): T[] {
  const ranked = items
    .map((item) => ({ item, score: scoreCommand(query, item.label, item.keywords, item.group) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
    .map((entry) => entry.item);
  return limit === undefined ? ranked : ranked.slice(0, limit);
}

/* -------------------------------------------------------------------------- */
/* Contact-detail queries                                                     */
/* -------------------------------------------------------------------------- */

/** Characters a phone number can be typed or pasted with. */
const PHONE_SHAPED = /^[\d\s+()./-]+$/;

/**
 * Reduce a phone number to the national subscriber digits.
 *
 * Phones are stored exactly as the person typed them (`z.string().trim()` on
 * the public forms), so the same subscriber is in the database as
 * `+91 98765 43210`, `098765-43210` and `9876543210`. Comparing the stored text
 * would make the palette's main promise — paste a number, find the person —
 * depend on which form they used.
 *
 * The country code and the trunk `0` are stripped in a loop so a doubled prefix
 * like `+91 098765 43210` also reduces, and only while something is left over:
 * a bare 10-digit number is never shortened.
 */
export function normalisePhone(value: string | null | undefined): string {
  let digits = String(value ?? "").replace(/\D/g, "");
  for (;;) {
    if (digits.length > 10 && digits.startsWith("91")) {
      digits = digits.slice(2);
      continue;
    }
    if (digits.length > 10 && digits.startsWith("0")) {
      digits = digits.slice(1);
      continue;
    }
    return digits;
  }
}

/**
 * Is this query a phone number rather than a name?
 *
 * Deliberately strict about the characters: "Priya 98765" is a name search that
 * happens to contain digits, and treating it as a number would match every
 * tutor whose phone contains 98765 and no Priya at all. Six digits is the
 * shortest fragment worth a lookup.
 */
export function looksLikePhone(query: string): boolean {
  const trimmed = query.trim();
  if (!PHONE_SHAPED.test(trimmed)) return false;
  return trimmed.replace(/\D/g, "").length >= 6;
}

/** `priya@`, `priya@gmail.com` — a local part and an `@`, nothing after a space. */
export function looksLikeEmail(query: string): boolean {
  return /^[^\s@]+@[^\s@]*$/.test(query.trim());
}

/* -------------------------------------------------------------------------- */
/* Record ranking                                                             */
/* -------------------------------------------------------------------------- */

export type RecordCandidate = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
};

/**
 * How well a person matches the query.
 *
 * Identifiers beat names, because someone who pasted a whole address or number
 * knows exactly who they want, and that row must not be pushed below a dozen
 * people who merely share a first name. Within each kind the usual order holds:
 * exact, then prefix, then anywhere.
 *
 * A name falls through to `scoreCommand` so a person's name behaves exactly
 * like a nav label — one scoring rule for the whole palette.
 */
export function scoreRecordMatch(query: string, candidate: RecordCandidate): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const email = (candidate.email ?? "").trim().toLowerCase();
  const phone = normalisePhone(candidate.phone);
  const wantedPhone = looksLikePhone(q) ? normalisePhone(q) : "";

  // A pasted identifier is unambiguous.
  if (email && email === q) return 2000;
  if (phone && wantedPhone && phone === wantedPhone) return 2000;

  if (email && looksLikeEmail(q)) {
    if (email.startsWith(q)) return 1800;
    if (email.includes(q)) return 1600;
  }

  if (phone && wantedPhone) {
    if (phone.startsWith(wantedPhone)) return 1800;
    if (phone.includes(wantedPhone)) return 1600;
  }

  const byName = scoreCommand(q, candidate.name ?? "");
  if (byName > 0) return byName;

  /**
   * Floor for a row the database matched inside an address without the query
   * reading as one — "gmail" finds every Gmail lead. Scored below the weakest
   * name match (`400 - label length`) so it never outranks a person found by
   * name, but above zero so the row is not dropped after the query that
   * produced it already ran.
   */
  if (email && email.includes(q)) return 100;
  return 0;
}

/* -------------------------------------------------------------------------- */
/* Result shapes                                                              */
/* -------------------------------------------------------------------------- */

export type RecordKind = "tutor" | "student" | "lead";

export type CommandDestination = { label: string; href: string; group: string };

export type CommandRecord = {
  kind: RecordKind;
  id: string;
  /** The person's name, as every list in the console shows it. */
  label: string;
  /** Masked contact details plus status — never a readable address or number. */
  detail: string;
  href: string;
  group: string;
};

export type CommandAction = { id: string; label: string; href: string; group: string };

/** A saved view the viewer may open: their own, or one shared with their team. */
export type CommandView = {
  id: string;
  label: string;
  href: string;
  /** The table it belongs to, e.g. "Leads & messages". */
  group: string;
};

export type CommandSearchResponse = {
  /**
   * Echoed back so the client can tell a response for the query it is showing
   * from one for a query the operator has already typed past.
   */
  query: string;
  destinations: CommandDestination[];
  views: CommandView[];
  records: CommandRecord[];
  actions: CommandAction[];
};

/* -------------------------------------------------------------------------- */
/* Indexed lookup patterns                                                    */
/* -------------------------------------------------------------------------- */

/** `%` and `_` are LIKE wildcards and `\` its escape: "100%" must not match everything. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export type LookupPatterns = {
  /** For `lower(name) LIKE`. */
  text: string;
  /** For `lower(email) LIKE`; null when the viewer may not search by address. */
  email: string | null;
  /** For the phone-digits expression; null when not searching by number. */
  phone: string | null;
};

/**
 * LIKE patterns for one record lookup.
 *
 * `prefix` is what the btree indexes in
 * database/migrations/phase15/030-a3-console-search-indexes.sql serve:
 * `lower(col) LIKE 'q%'` and, for phones, the last ten digits starting with
 * the national number. `contains` is the old `%q%` scan, kept only as the
 * fallback the route runs when the prefix found nobody.
 *
 * Lowercased here and compared against `lower(col)` there: an index on
 * `lower(col)` is never used by ILIKE.
 */
export function lookupPatterns(
  query: string,
  options: { contact: boolean; mode: "prefix" | "contains" },
): LookupPatterns {
  const term = escapeLike(query.trim().toLowerCase());
  const like = options.mode === "prefix" ? `${term}%` : `%${term}%`;
  const digits = options.contact && looksLikePhone(query) ? normalisePhone(query) : "";
  let phone: string | null = null;
  if (digits) {
    // Ten digits is the national number the index is built on; a longer one
    // (a foreign country code normalisePhone does not strip) is matched on its
    // own last ten.
    phone = options.mode === "prefix" ? `${digits.length > 10 ? digits.slice(-10) : digits}%` : `%${digits}%`;
  }
  return { text: like, email: options.contact ? like : null, phone };
}

/* -------------------------------------------------------------------------- */
/* Capability gating                                                          */
/* -------------------------------------------------------------------------- */

/** What a record group costs to see. No capability, no rows — not even masked. */
export const RECORD_CAPABILITY: Record<RecordKind, Capability> = {
  tutor: "people.view",
  student: "people.view",
  lead: "leads.view",
};

export const RECORD_KIND_LABEL: Record<RecordKind, string> = {
  tutor: "Tutor",
  student: "Student",
  lead: "Lead",
};

const RECORD_KINDS = Object.keys(RECORD_CAPABILITY) as RecordKind[];

/** Which person groups this viewer may be shown at all. */
export function allowedRecordKinds(capabilities: Iterable<string>): RecordKind[] {
  const held = new Set(capabilities);
  return RECORD_KINDS.filter((kind) => held.has(RECORD_CAPABILITY[kind]));
}

export type CommandActionDef = Labelled & {
  id: string;
  href: string;
  group: string;
  capability: Capability;
};

/**
 * The verbs the palette offers.
 *
 * Every entry is a real route that already exists and a capability that already
 * gates it — the palette is a faster way to the work, never a second way to do
 * it. There is no handler here on purpose: an action that mutates belongs
 * behind a reason dialog on its own screen, not behind a fuzzy match.
 */
export const COMMAND_ACTIONS: CommandActionDef[] = [
  { id: "add-account", label: "Add a student or tutor", href: "/admin/accounts", group: "People", capability: "access.manage", keywords: "create new account signup" },
  { id: "new-tutor", label: "Create a tutor profile", href: "/admin/tutors/new", group: "People", capability: "tutors.edit", keywords: "new tutor add teacher" },
  { id: "invite-staff", label: "Invite a staff member", href: "/admin/people/add", group: "People", capability: "people.add", keywords: "admin grant level team" },
  { id: "verify-tutor", label: "Verify tutor documents", href: "/admin/new-tutor-apps", group: "People", capability: "tutors.verify", keywords: "id proof degree onboarding check" },
  { id: "work-leads", label: "Work the lead queue", href: "/admin/leads", group: "Demand", capability: "leads.view", keywords: "enquiries follow up contact" },
  { id: "book-demo", label: "Schedule a demo class", href: "/admin/demo-bookings", group: "Demand", capability: "sessions.manage", keywords: "trial booking slot" },
  { id: "post-job", label: "Post a job", href: "/admin/jobs", group: "Demand", capability: "content.edit", keywords: "vacancy hiring role" },
  { id: "moderate-reviews", label: "Moderate tutor reviews", href: "/admin/teacher-reviews", group: "Teaching", capability: "reviews.moderate", keywords: "ratings approve reject feedback" },
  { id: "record-payment", label: "Record a payment", href: "/admin/payments", group: "Money", capability: "payments.record", keywords: "razorpay invoice receipt mark paid" },
  { id: "write-post", label: "Write a blog post", href: "/admin/blog", group: "Content", capability: "content.edit", keywords: "article draft publish" },
  { id: "new-page", label: "Build a landing page", href: "/admin/pages", group: "Content", capability: "content.edit", keywords: "cms seo page create" },
  { id: "generate-pages", label: "Generate pages with AI", href: "/admin/generator", group: "Growth", capability: "seo.manage", keywords: "bulk write programmatic" },
  { id: "upload-media", label: "Upload an image", href: "/admin/assets", group: "Content", capability: "media.manage", keywords: "media library file asset" },
  { id: "import-csv", label: "Import a CSV", href: "/admin/imports", group: "Content", capability: "content.edit", keywords: "bulk upload spreadsheet" },
  { id: "reveal-log", label: "See who read contact details", href: "/admin/logs/reveals", group: "Logs", capability: "logs.view", keywords: "pii unmask audit reveal" },
  { id: "access-review", label: "Roles & levels: who can do what", href: "/admin/system/roles", group: "System", capability: "access.manage", keywords: "capability matrix grants quarterly role level hierarchy l0 l1 l2 l3 super admin" },
];

/** The actions this viewer holds the capability for. */
export function allowedActions(capabilities: Iterable<string>): CommandActionDef[] {
  const held = new Set(capabilities);
  return COMMAND_ACTIONS.filter((action) => held.has(action.capability));
}
