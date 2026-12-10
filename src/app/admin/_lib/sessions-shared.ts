import type { LocalTime } from "@/lib/sessions/timezone";

/**
 * The parts of the teaching-operations surfaces a CLIENT component may import.
 *
 * No `server-only`, no `prisma`, no Node built-ins. Same split as
 * `./threads-shared.ts`, and for the same reason: `./sessions.ts` begins with
 * `import "server-only"`, and a client component importing a VALUE from it
 * pulls `server-only` into a browser bundle. Webpack then refuses the module,
 * which does not break one page — it breaks **every page under `/admin`**,
 * because they share one compilation. That shipped once already and returned
 * HTTP 500 on the whole console while typecheck, lint and the suite were green.
 *
 * `import type` from `./sessions.ts` stays safe: TypeScript erases it.
 *
 * `./sessions.ts` re-exports everything here, so server code keeps importing
 * from one place.
 */

/* -------------------------------------------------------------------------- */
/* Status                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The statuses in `TeachingSession.status`.
 *
 * `rescheduled` is a terminal state on the OLD row, not a transition: a move
 * creates a new row pointing back through `rescheduledFromId`, so the history
 * shows the move rather than a gap. Editing the time in place would erase the
 * fact that a family was told a different time once.
 */
export const SESSION_STATUSES = [
  "scheduled",
  "completed",
  "cancelled",
  "no_show",
  "rescheduled",
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

export function isSessionStatus(value: unknown): value is SessionStatus {
  return typeof value === "string" && (SESSION_STATUSES as readonly string[]).includes(value);
}

export const SESSION_STATUS_LABELS: Record<SessionStatus, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No-show",
  rescheduled: "Rescheduled",
};

export const SESSION_MODES = ["online", "in-person"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

export function isSessionMode(value: unknown): value is SessionMode {
  return typeof value === "string" && (SESSION_MODES as readonly string[]).includes(value);
}

/**
 * Who cancelled, which is what decides whether anybody pays.
 *
 * Mirrors `CancellationReason` in `@/lib/sessions/cancellation`, which is
 * where the consequence lives. Listed here only so a `<select>` can offer
 * them without reaching into a server module.
 */
export const CANCELLATION_REASONS = ["student", "tutor", "operations", "no-show"] as const;

export const CANCELLATION_REASON_LABELS: Record<(typeof CANCELLATION_REASONS)[number], string> = {
  student: "The family cancelled",
  tutor: "The tutor cancelled",
  operations: "IB Gram cancelled",
  "no-show": "Nobody joined",
};

/** 0 = Sunday, matching `Date.getUTCDay()` and `TutorAvailability.dayOfWeek`. */
export const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/** GET-param filters, as `/admin/leads` and `/admin/conversations` do it. */
export type SessionFilters = {
  tutorId: string;
  studentId: string;
  status: SessionStatus | null;
  /** Inclusive `YYYY-MM-DD`, read as a UTC day boundary. */
  from: string;
  /** Inclusive `YYYY-MM-DD`. */
  to: string;
};

export function hasActiveSessionFilter(filters: SessionFilters): boolean {
  return Boolean(
    filters.tutorId || filters.studentId || filters.status || filters.from || filters.to,
  );
}

/* -------------------------------------------------------------------------- */
/* Row shapes                                                                 */
/* -------------------------------------------------------------------------- */

export type AttendanceMark = {
  userId: string;
  role: string;
  status: string;
  markedById: string | null;
  markedAt: Date;
  note: string | null;
  personName: string;
};

/**
 * One session, with its time rendered in BOTH people's zones.
 *
 * Two renderings rather than one plus an offset, because the whole point of
 * `@/lib/sessions/timezone` is that a Delhi tutor and a Dubai family do not
 * share a clock. An operator reading one column and converting in their head
 * is how a class gets moved to an hour nobody agreed to.
 *
 * `cancellationFee` is a fixed-scale STRING, not a number: it crosses a
 * server/client boundary and `Decimal` does not survive serialisation, while
 * a float would reintroduce exactly the drift `Decimal` exists to prevent.
 */
export type SessionRow = {
  id: string;
  subject: string;
  status: string;
  mode: string;
  /** UTC, always. The zone is applied at render, always. */
  scheduledAt: Date;
  durationMinutes: number;

  tutorId: string;
  tutorName: string;
  tutorZone: string;
  tutorLocal: LocalTime;

  studentId: string | null;
  studentName: string;
  studentZone: string;
  studentLocal: LocalTime;

  packageId: string | null;
  meetLink: string | null;

  /** Always null for a viewer without `money.rates`: the read never selects it. */
  cancellationFee: string | null;
  cancellationNote: string | null;
  /** "student" | "tutor" | "admin" | "system"; null before phase14 or when never cancelled. */
  cancelledBy: string | null;
  /** Minutes the tutor joined the Studio after the start; null when on time or unknown. */
  lateStartMinutes: number | null;
  currency: string;
  rescheduledFromId: string | null;

  startedAt: Date | null;
  endedAt: Date | null;

  marks: AttendanceMark[];
  hasLessonNote: boolean;
};

export type PersonPick = { id: string; name: string };

/** A weekly availability slot, as the timetable screen reads it. */
export type SlotRow = {
  id: string;
  tutorId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  mode: string;
  isActive: boolean;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

/** Every action on these surfaces returns this. Nothing throws. */
export type SessionActionResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * A cancellation quote, serialised for the confirm step.
 *
 * `quotedAt` travels with the fee so the confirm can recompute at the SAME
 * instant. The plan's test is "the figure shown matches the figure charged",
 * and that only holds if both calls hand `quoteCancellation` one `now` — a
 * clock ticking past the free-notice boundary between the dialog opening and
 * the button being pressed must not change the number.
 */
export type QuotedCancellation = {
  sessionId: string;
  reason: string;
  /** ISO 8601. The instant the quote was computed at. */
  quotedAt: string;
  /** Fixed-scale decimal string, never a float. */
  fee: string;
  currency: string;
  consumesSession: boolean;
  waived: boolean;
  explanation: string;
};

/**
 * A previewed package schedule, serialised for the confirm step.
 *
 * `instants` is the authority: the confirm sends exactly these back and the
 * server books exactly these. Re-planning at save time would be free to move a
 * class the operator had already read out to a parent.
 */
export type PackagePlan = {
  packageId: string;
  subject: string;
  tutorName: string;
  tutorZone: string;
  studentZone: string;
  durationMinutes: number;
  /** ISO 8601 instants, in order. */
  instants: string[];
  /** One line per proposal: the tutor's clock beside the family's. */
  lines: string[];
  /** Requested sessions the planner could not place. Never hidden. */
  unplaced: number;
  note: string | null;
  endsAt: string | null;
};

/**
 * How long a quote stays good for.
 *
 * A quote carries its own instant so the figure cannot drift — which also
 * means a stale one would let somebody hold yesterday's free cancellation
 * forever. Ten minutes is long enough to read the dialog and short enough that
 * the notice period still means something.
 */
export const QUOTE_TTL_MINUTES = 10;
