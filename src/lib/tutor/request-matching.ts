/**
 * Which open student requests a tutor may see, and how much of each one.
 *
 * Pure. No Prisma, no `server-only`, no network.
 *
 * ## The two rules that are not about matching
 *
 * **An unverified tutor sees nothing.** Checked first, before subject,
 * curriculum or anything else, and it returns an empty list rather than a
 * filtered one. Verification is the only thing standing between a stranger and
 * a child's address, so it cannot be one predicate among several in a filter
 * chain where a later refactor can reorder it away.
 *
 * **Student PII is masked until the match is accepted**, and the masked and
 * unmasked requests are DIFFERENT TYPES — not one type with nullable fields.
 * `MaskedRequest` has no `student` property at all, so a component typed for it
 * cannot read a phone number even if one were somehow attached: there is no
 * field to read. The usual approach — one shape with `phone: string | null` —
 * puts the whole guarantee in whoever remembers to null the field, and the
 * first surface that forgets leaks a parent's number to every tutor in the
 * city. Here, forgetting is a compile error.
 *
 * The only door between them is `unmaskRequest`, and it demands the acceptance
 * record before it will open.
 */

export type TeachingMode = "online" | "home" | "hybrid";

/** How soon the family needs somebody. Decides the order of the feed. */
export type RequestUrgency = "immediate" | "this-week" | "flexible";

const URGENCY_RANK: Record<RequestUrgency, number> = {
  immediate: 0,
  "this-week": 1,
  flexible: 2,
};

/** A tutor, as matching sees them. */
export type MatchableTutor = {
  tutorId: string;
  /** `Tutor.verified`. False means this function returns nothing, always. */
  verified: boolean;
  /**
   * `Tutor.status === "active" && Tutor.approved` — the public listing gate.
   *
   * A paused or unapproved profile is hidden from every student, so a proposal
   * from it would land on a family who cannot open the profile it points at.
   * False means this function returns nothing, like `verified`.
   */
  listed: boolean;
  /**
   * Duty: "I am taking new students" / "I am full".
   *
   * Separate from verification and separate from profile visibility, because
   * they fail differently. A full tutor is in good standing and still teaching;
   * routing simply must stop sending them work they will not answer, which is
   * what makes the response-time measure meaningful for everybody else.
   */
  acceptingStudents: boolean;
  subjectSlugs: readonly string[];
  /** "IB" | "IGCSE" | "BOTH" — `Curriculum` as stored. */
  curricula: readonly string[];
  /** City slugs the tutor can physically reach. */
  citySlugs: readonly string[];
  modes: readonly TeachingMode[];
};

/** The student's contact details. The thing being protected. */
export type StudentContact = {
  name: string;
  email: string;
  phone: string;
};

/**
 * An open request as it comes out of the database, PII and all.
 *
 * Never hand one of these to a component. `maskRequest` is the only thing that
 * should consume it.
 */
export type OpenRequest = {
  id: string;
  subjectSlug: string;
  subjectName: string;
  /** "IB" | "IGCSE" | "BOTH". */
  curriculum: string;
  citySlug: string | null;
  /** The locality, which is safe to show: it is not the address. */
  areaName: string | null;
  mode: TeachingMode;
  grade: string;
  /** A band, never an exact figure, and never used in arithmetic here. */
  budgetBand: string | null;
  urgency: RequestUrgency;
  createdAt: Date;
  student: StudentContact;
};

/** The safe fields — everything a tutor needs to decide whether to pitch. */
type RequestFacts = {
  id: string;
  subjectSlug: string;
  subjectName: string;
  curriculum: string;
  citySlug: string | null;
  areaName: string | null;
  mode: TeachingMode;
  grade: string;
  budgetBand: string | null;
  urgency: RequestUrgency;
  createdAt: Date;
};

/**
 * What a tutor sees before the family has accepted them.
 *
 * `visibility` is a literal discriminant so `if (request.visibility ===
 * "unmasked")` narrows, and so a function that wants the full record cannot be
 * passed this one. There is no `student` field to omit, forget or null.
 */
export type MaskedRequest = RequestFacts & {
  readonly visibility: "masked";
  /** "A." — enough to address them, not enough to find them. */
  studentInitial: string;
};

/** What a tutor sees after acceptance. The only shape carrying contact details. */
export type UnmaskedRequest = RequestFacts & {
  readonly visibility: "unmasked";
  student: StudentContact;
  acceptedAt: Date;
};

/** Why the feed is empty. The surface renders this sentence instead of a blank box. */
export type MatchBlock = "unverified" | "paused" | "off-duty" | "no-subjects" | null;

export type MatchVerdict = {
  /** Masked, always. Acceptance happens one request at a time, elsewhere. */
  requests: MaskedRequest[];
  /** Non-null when the tutor is excluded wholesale rather than simply unmatched. */
  blockedBy: MatchBlock;
  /** One sentence explaining an empty feed. Null when there is something to show. */
  emptyReason: string | null;
};

export class MatchError extends Error {}

/** Case and whitespace vary between the admin forms and the public ones. */
const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

/**
 * `BOTH` on either side matches anything.
 *
 * It is a real value of the `Curriculum` enum and it means "I teach both", so a
 * strict equality check would hide every IB request from a tutor who teaches IB
 * and IGCSE — the most qualified people on the platform seeing the fewest
 * requests.
 */
function curriculumMatches(tutorCurricula: readonly string[], requested: string): boolean {
  const want = norm(requested);
  if (!want) return false;
  return tutorCurricula.some((c) => {
    const have = norm(c);
    return have === want || have === "both" || want === "both";
  });
}

/**
 * Mode, and the city that comes with it.
 *
 * Online ignores geography entirely — a Gurgaon tutor teaching a Dubai student
 * online is the normal case here, and filtering online requests by city would
 * throw away most of the platform's own supply.
 *
 * Anything in person needs the tutor to actually be able to get there, so city
 * is required and a request with no city cannot be matched in person at all.
 * Hybrid accepts a tutor who offers hybrid, and also one who offers online and
 * home separately: that is the same person describing themselves differently.
 */
function modeMatches(tutor: MatchableTutor, request: { mode: TeachingMode; citySlug: string | null }): boolean {
  const modes = tutor.modes.map(norm);
  const offers = (mode: TeachingMode) => modes.includes(mode);

  if (request.mode === "online") return offers("online");

  const cityOk = request.citySlug !== null && tutor.citySlugs.some((c) => norm(c) === norm(request.citySlug));
  if (!cityOk) return false;

  if (request.mode === "home") return offers("home");
  return offers("hybrid") || (offers("online") && offers("home"));
}

/** Strip the PII. The only way a request becomes renderable. */
export function maskRequest(request: OpenRequest): MaskedRequest {
  const { student, ...facts } = request;
  return {
    ...facts,
    visibility: "masked",
    studentInitial: initialOf(student.name),
  };
}

function initialOf(name: string): string {
  const first = name.trim().charAt(0).toUpperCase();
  // No name is not an error here — it is a form somebody half filled in. A
  // thrown exception would take the whole feed down over one bad row.
  return first ? `${first}.` : "—";
}

/**
 * The feed.
 *
 * Returns masked requests only. There is no option to return unmasked ones,
 * because a boolean parameter that switches PII on is a boolean somebody will
 * eventually pass `true` to from a list view.
 */
export function matchOpenRequests(
  tutor: MatchableTutor,
  requests: readonly OpenRequest[],
): MatchVerdict {
  // First, and on its own. See the header.
  if (!tutor.verified) {
    return {
      requests: [],
      blockedBy: "unverified",
      emptyReason:
        "Student requests appear here once your verification is complete. Finish your checklist to start receiving them.",
    };
  }

  if (!tutor.listed) {
    return {
      requests: [],
      blockedBy: "paused",
      emptyReason:
        "Your profile is paused or still waiting for approval, so families cannot see it and new requests are going to other tutors. Make your profile live again to see them.",
    };
  }

  if (!tutor.acceptingStudents) {
    return {
      requests: [],
      blockedBy: "off-duty",
      emptyReason:
        "You have marked yourself full, so new requests are going to other tutors. Switch back to taking new students to see them.",
    };
  }

  if (tutor.subjectSlugs.length === 0) {
    return {
      requests: [],
      blockedBy: "no-subjects",
      emptyReason: "Add the subjects you teach and matching requests will appear here.",
    };
  }

  const subjects = new Set(tutor.subjectSlugs.map(norm));

  const matched = requests
    .filter(
      (request) =>
        subjects.has(norm(request.subjectSlug)) &&
        curriculumMatches(tutor.curricula, request.curriculum) &&
        modeMatches(tutor, request),
    )
    /**
     * Most urgent first, and within one urgency the request that has waited
     * longest. Newest-first would leave the family who asked on Monday behind
     * every family who asked since.
     */
    .sort(
      (a, b) =>
        URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .map(maskRequest);

  return {
    requests: matched,
    blockedBy: null,
    emptyReason:
      matched.length === 0
        ? "No open requests match your subjects right now. Adding a curriculum or an area widens what reaches you."
        : null,
  };
}

/** Proof that the family agreed to share their details. */
export type Acceptance = {
  requestId: string;
  tutorId: string;
  acceptedAt: Date;
};

/**
 * Open the envelope.
 *
 * Throws rather than returning a masked request on failure: a caller that
 * ignored a null would render an empty contact panel, and a caller that ignored
 * a thrown error renders nothing at all. For a PII boundary, nothing is the
 * right failure.
 *
 * The acceptance is checked against both ids. Taking the tutor's word for which
 * request they accepted is how one tutor reads another tutor's match.
 */
export function unmaskRequest(
  request: MaskedRequest,
  contact: StudentContact,
  acceptance: Acceptance,
  tutorId: string,
): UnmaskedRequest {
  if (acceptance.requestId !== request.id) {
    throw new MatchError("That acceptance is for a different request.");
  }
  if (acceptance.tutorId !== tutorId) {
    throw new MatchError("That acceptance belongs to another tutor.");
  }

  /**
   * Destructured to DROP two keys, not to read them.
   *
   * `visibility` and `studentInitial` describe the masked shape, and the row
   * being built here is the unmasked one — carrying either across would leave
   * a record that says "masked" while holding the student's contact details.
   *
   * The `_` prefix is the convention for a deliberately-unused binding, but
   * this repo's eslint config does not set `varsIgnorePattern`, so the rule is
   * silenced here with the reason rather than by widening the config for every
   * file in the project.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { visibility: _masked, studentInitial: _initial, ...facts } = request;
  return { ...facts, visibility: "unmasked", student: contact, acceptedAt: acceptance.acceptedAt };
}
