/**
 * A tutor sees only their own students.
 *
 * Pure. No Prisma, no `server-only`, no clock.
 *
 * ## This is the data-isolation rule for the whole tutor module
 *
 * Three rules, and they are not independent:
 *
 *   1. **A tutor sees only their own students.** Scoped by the SIGNED-IN tutor,
 *      never by an id out of the URL. A roster route that reads
 *      `/students/[id]` and fetches that id has already lost — the id is a
 *      guess anybody can change.
 *   2. **A past student is visible but read-only.** Their history is the
 *      tutor's own teaching record and deleting their access to it would be
 *      destroying the notes they wrote. Writing to that record is a different
 *      matter: nobody should be filing attendance against a relationship that
 *      ended.
 *   3. **Parent contact appears only with consent.** A phone number given to
 *      the platform is not a phone number given to every tutor who ever taught
 *      the child.
 *
 * ## Modelled so a surface cannot bypass it
 *
 * The isolation is not a filter a caller is trusted to remember. It is the
 * SHAPE of what comes out: `RosterEntry` has no `tutorId`, and its
 * `parentContact` is `null` unless consent was given, so there is nothing for a
 * page to leak even by accident. Nothing in this module returns a
 * `RosterStudent` — the unscoped input type — so "just render the raw row" is
 * not an available mistake.
 *
 * `studentFor()` takes the viewer first and the URL id second, and returns null
 * when they do not match. That is deliberately the easiest thing to call, so
 * the safe path is also the short one.
 */

export type RosterRelationship = "active" | "past";

export type ParentContact = {
  name: string | null;
  email: string | null;
  phone: string | null;
};

/** A student row as it comes out of the database, before scoping. */
export type RosterStudent = {
  id: string;
  /** The tutor who teaches them. Compared against the signed-in tutor. */
  tutorId: string;
  displayName: string;
  subject?: string | null;
  /** Anything but "active" is treated as past — see `relationshipOf`. */
  relationship?: RosterRelationship | string | null;
  lastSessionAt?: Date | null;
  nextSessionAt?: Date | null;
  sessionsRemaining?: number | null;
  /** Attainment band 1–7, where one has been set. */
  band?: number | null;
  parent?: {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    /** Consent to share contact details with this student's tutor. */
    consent?: boolean | null;
  } | null;
};

export type RosterEntry = {
  id: string;
  displayName: string;
  subject: string | null;
  status: RosterRelationship;
  /** True for a past student: the record is readable, not writable. */
  readOnly: boolean;
  lastSessionAt: Date | null;
  nextSessionAt: Date | null;
  sessionsRemaining: number | null;
  band: number | null;
  /** Null unless the parent consented. There is no other way to get it. */
  parentContact: ParentContact | null;
  /** Why the contact is not shown, as a sentence. Null when it is shown. */
  parentContactWithheld: string | null;
};

export const ROSTER_ACTIONS = [
  "view",
  "message",
  "add-note",
  "set-homework",
  "mark-attendance",
  "view-parent-contact",
] as const;

export type RosterAction = (typeof ROSTER_ACTIONS)[number];

/**
 * Anything that is not exactly "active" is past.
 *
 * The safe direction. A relationship status this module has not been taught
 * about — "paused", "disputed", a typo in a migration — reads as read-only,
 * which costs a tutor one support message. Defaulting the other way would let
 * an unrecognised status quietly grant write access to a record, and nobody
 * would be looking.
 */
function relationshipOf(value: unknown): RosterRelationship {
  return typeof value === "string" && value.trim().toLowerCase() === "active" ? "active" : "past";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The parent's details, or the reason they are not here.
 *
 * Consent must be the boolean `true`. Not truthy — `"false"`, `"no"` and `1`
 * are all truthy, and a consent flag that arrives as a string from a form or a
 * Json column is exactly how a strict rule becomes a permissive one.
 */
function parentFor(student: RosterStudent): Pick<RosterEntry, "parentContact" | "parentContactWithheld"> {
  const parent = student.parent;
  if (!parent || typeof parent !== "object") {
    return { parentContact: null, parentContactWithheld: "No parent is on this student's record." };
  }
  if (parent.consent !== true) {
    return {
      parentContact: null,
      parentContactWithheld: "The parent has not agreed to share their contact details.",
    };
  }

  const contact: ParentContact = {
    name: text(parent.name),
    email: text(parent.email),
    phone: text(parent.phone),
  };

  // Consent to share nothing is still nothing to show, and "contact the parent"
  // under three blank fields is worse than saying so.
  if (!contact.name && !contact.email && !contact.phone) {
    return {
      parentContact: null,
      parentContactWithheld: "The parent agreed to be contacted but has not left any details.",
    };
  }

  return { parentContact: contact, parentContactWithheld: null };
}

function toEntry(student: RosterStudent): RosterEntry {
  const status = relationshipOf(student.relationship);
  const sessionsRemaining =
    typeof student.sessionsRemaining === "number" && Number.isFinite(student.sessionsRemaining)
      ? student.sessionsRemaining
      : null;
  const band =
    typeof student.band === "number" && Number.isFinite(student.band) ? student.band : null;

  return {
    id: student.id,
    displayName: student.displayName,
    subject: text(student.subject),
    status,
    readOnly: status === "past",
    lastSessionAt: student.lastSessionAt ?? null,
    nextSessionAt: student.nextSessionAt ?? null,
    sessionsRemaining,
    band,
    ...parentFor(student),
  };
}

/** Does this row belong to the signed-in tutor? The one comparison that matters. */
function ownedBy(viewerTutorId: string, student: RosterStudent): boolean {
  // Both sides trimmed and compared as strings. A blank viewer id matches
  // nothing: an unauthenticated caller must not come out holding the whole
  // roster because `undefined === undefined`.
  const viewer = (viewerTutorId ?? "").trim();
  if (!viewer) return false;
  return (student.tutorId ?? "").trim() === viewer;
}

/**
 * The tutor's roster: their own students, redacted, newest contact first.
 *
 * Takes every student row it is given and returns only the ones that are
 * theirs. Passing the whole table is therefore safe, which is the point —
 * the caller cannot widen the result by forgetting a `where`.
 */
export function rosterFor(
  viewerTutorId: string,
  students: readonly RosterStudent[],
): RosterEntry[] {
  return students
    .filter((student) => ownedBy(viewerTutorId, student))
    .map(toEntry)
    .sort((a, b) => {
      // Active first, then the most recently taught: the roster is a work
      // queue, and a student taught yesterday is the one being looked for.
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      const left = a.lastSessionAt?.getTime() ?? 0;
      const right = b.lastSessionAt?.getTime() ?? 0;
      return right - left || a.displayName.localeCompare(b.displayName);
    });
}

/**
 * One student, by the id in the URL.
 *
 * Returns null when the id is not this tutor's — never throws, because a
 * not-found and a not-yours must be indistinguishable from outside. A route
 * that renders "you are not allowed to see Priya Sharma" has leaked that Priya
 * Sharma exists and who teaches her.
 */
export function studentFor(
  viewerTutorId: string,
  students: readonly RosterStudent[],
  studentId: string,
): RosterEntry | null {
  const wanted = (studentId ?? "").trim();
  if (!wanted) return null;
  const found = students.find(
    (student) => ownedBy(viewerTutorId, student) && student.id.trim() === wanted,
  );
  return found ? toEntry(found) : null;
}

/**
 * May this tutor do this to this student?
 *
 * Takes the ENTRY, not the raw row — an entry only exists if it survived
 * `rosterFor`/`studentFor`, so ownership is already settled by the time anybody
 * asks about an action. A permission check that could be called on an unscoped
 * row would be a second place for the isolation rule to be got wrong.
 */
export function allows(entry: RosterEntry, action: RosterAction): boolean {
  switch (action) {
    case "view":
      return true;
    case "view-parent-contact":
      return entry.parentContact !== null;
    case "message":
    case "add-note":
    case "set-homework":
    case "mark-attendance":
      // Every write, and messaging, needs a live relationship.
      return !entry.readOnly;
    default:
      // An action this module has not been taught about is refused. A new
      // action defaulting to "allowed" is how a permission model rots.
      return false;
  }
}

/** Why an action is refused, for the disabled control's tooltip. */
export function refusalReason(entry: RosterEntry, action: RosterAction): string | null {
  if (allows(entry, action)) return null;
  if (action === "view-parent-contact") {
    return entry.parentContactWithheld ?? "Parent contact is not available.";
  }
  if (entry.readOnly) {
    return `${entry.displayName} is a past student. Their record is read-only.`;
  }
  return "That is not something you can do here.";
}
