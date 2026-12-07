import type { ThreadKind, SlaBand } from "@/lib/threads/types";

/**
 * The parts of the conversations surface a CLIENT component may import.
 *
 * No `server-only`, no `prisma`, no Node built-ins — nothing here can reach a
 * database or a secret, which is the entire point.
 *
 * ## Why this file exists
 *
 * `./threads.ts` begins with `import "server-only"`, correctly: it reads the
 * database and must never be bundled for a browser. But it also held the
 * broadcast audience constants, and `BroadcastComposer.tsx` — a client
 * component — imported three of them as VALUES. A value import is a real
 * runtime import, so `server-only` was pulled into a client bundle and webpack
 * refused the whole module graph.
 *
 * The consequence was not a broken broadcast page. It was a **Build Error on
 * every page in `/admin`**, including the dashboard, because one refused
 * module fails the compilation that all of them share. Six Phase 7 pages
 * returned HTTP 500 and so did the console itself.
 *
 * None of typecheck, lint or 2,631 passing tests caught it: the import is
 * perfectly typed, perfectly linted, and the rule it breaks is a bundler
 * boundary that only exists at build time. It took loading a page.
 *
 * ## The rule this encodes
 *
 * A client component may import from `./threads-shared`, never from
 * `./threads`. `threads.ts` re-exports everything here, so server code can
 * keep importing from one place and nothing had to be rewritten.
 *
 * `import type` from `./threads` is still safe — TypeScript erases it, so no
 * runtime import survives. `ConversationControls.tsx` and `TeamChatPanels.tsx`
 * do exactly that and were never part of the failure.
 */

/** Audience categories a broadcast can be aimed at. */
export const AUDIENCE_TYPES = ["student", "tutor", "parent", "all"] as const;
export type AudienceType = (typeof AUDIENCE_TYPES)[number];

export function isAudienceType(value: string): value is AudienceType {
  return (AUDIENCE_TYPES as readonly string[]).includes(value);
}

export const AUDIENCE_LABELS: Record<AudienceType, string> = {
  student: "Students",
  tutor: "Tutors",
  parent: "Parents",
  all: "Students, tutors and parents",
};

export type AudienceFilter = { type: AudienceType; city: string; status: string };

/**
 * The account states a broadcast may be aimed at.
 *
 * `deleted` is deliberately absent. A deleted account is a person who asked to
 * leave, and mailing them an announcement is the one thing that turns a
 * deletion into a complaint.
 */
export const USER_STATUSES = ["active", "invited", "suspended"] as const;

/** Somebody an operator can pick: a broadcast recipient, a thread subject. */
export type PersonOption = {
  userId: string;
  name: string;
  email: string;
  kind: string;
  city: string | null;
};

export type ThreadSort = "recent" | "waiting";

export type ThreadFilters = {
  kind: ThreadKind | null;
  /** Free text matched against a participant's name, username or email. */
  participant: string;
  city: string;
  sla: SlaBand | null;
  /** "unanswered for at least N minutes". */
  unanswered: number | null;
  sort: ThreadSort;
};
