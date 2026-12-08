/**
 * Where a tutor stands in verification, requirement by requirement.
 *
 * Pure. Data in, verdicts out — no Prisma, no `server-only`, no clock of its
 * own. Three reasons it is shaped this way:
 *
 * 1. **The tutor and the reviewer must see the same thing.** The checklist on
 *    the tutor's verification page, the badge on the dashboard and the admin
 *    queue all call this. A second copy of "what counts as verified" living in
 *    a page component is how a tutor gets told they are done while the queue
 *    still shows them pending.
 * 2. **Silent waiting is the complaint.** Every requirement resolves to a state
 *    the tutor can read, and a rejection carries the reviewer's own words. A
 *    requirement simply absent from the list reads as "nothing is wrong", which
 *    is the worst of the five possible answers.
 * 3. **The flip to verified must happen exactly once.** It is a write against a
 *    live row and it fires email. So the decision is computed here, from the
 *    tutor's CURRENT verified flag, and the caller does nothing when
 *    `shouldMarkVerified` is false. A caller that recomputes "are they done?"
 *    for itself will flip a second time on the next page load.
 */

/** The nine things a tutor has to produce. Declaration order is display order. */
export const REQUIREMENTS = [
  "id-front",
  "id-back",
  "degree",
  "qualifications",
  "subjects",
  "photo",
  "intro",
  "availability",
  "bank-details",
] as const;

export type RequirementKey = (typeof REQUIREMENTS)[number];

export const REQUIREMENT_LABELS: Record<RequirementKey, string> = {
  "id-front": "Photo ID, front",
  "id-back": "Photo ID, back",
  degree: "Degree certificate",
  qualifications: "Qualification details",
  subjects: "Subjects you teach",
  photo: "Profile photo",
  intro: "Introduction",
  availability: "Weekly availability",
  "bank-details": "Bank details",
};

/**
 * The five states, and nothing else.
 *
 * `submitted` and `under-review` are kept apart deliberately. "We have it" and
 * "somebody is looking at it right now" are different answers to the only
 * question a waiting tutor is asking, and collapsing them into one is exactly
 * the silence this phase exists to end.
 */
export type RequirementState =
  | "not-started"
  | "submitted"
  | "under-review"
  | "verified"
  | "needs-attention";

/**
 * Which requirements a human has to approve.
 *
 * Exported so it is tunable without editing the rules. The split is real: an
 * ID scan is checked against a person, whereas a tutor choosing their own
 * subjects is them telling us a fact about themselves. Putting the second kind
 * behind a reviewer would leave a tutor stuck at "submitted" on their own
 * profile photo for a week, which is a queue nobody would ever work.
 *
 * Anything listed here reaches `verified` only through a review row; everything
 * else is verified the moment the tutor supplies it.
 */
export const REVIEWED_REQUIREMENTS: readonly RequirementKey[] = [
  "id-front",
  "id-back",
  "degree",
  "qualifications",
];

/**
 * One reviewer decision, as stored.
 *
 * `status` is a plain string, not a union, because that is what the column is
 * (`TutorVerification.status`) and a value the database can hold but the type
 * cannot is a crash at the boundary rather than a verdict. Unknown values are
 * handled below instead of being made unrepresentable here.
 */
export type ReviewRow = {
  key: RequirementKey;
  /** pending | under-review | approved | rejected | more-needed */
  status: string;
  /** The reviewer's own words. Required on rejected and more-needed. */
  decisionNote?: string | null;
  /** When the tutor last supplied this. Decides which row wins on a re-upload. */
  submittedAt?: Date | null;
};

export type VerificationInput = {
  /** Reviewer decisions. Several rows per key is normal — a re-upload adds one. */
  reviews: readonly ReviewRow[];
  /**
   * Has the tutor supplied this at all? Absent or false means not started.
   *
   * Separate from `reviews` because the two answer different questions: this
   * one is "is there anything there", computed from the profile tables, and a
   * review row is "what did a human say about it".
   */
  provided: Partial<Record<RequirementKey, boolean>>;
  /** `Tutor.verified` as it stands right now. The guard against a second flip. */
  alreadyVerified: boolean;
};

export type RequirementVerdict = {
  key: RequirementKey;
  label: string;
  state: RequirementState;
  /**
   * Why it needs attention, in the reviewer's words. Non-null whenever the
   * state is `needs-attention`, and null in every other state — a reason
   * attached to a passing requirement reads as a problem that is not there.
   */
  reason: string | null;
  /** True when only a reviewer can move this forward, so the UI can say so. */
  awaitingReviewer: boolean;
};

export type VerificationVerdict = {
  requirements: RequirementVerdict[];
  /** Requirements not yet `verified`, in display order. */
  outstanding: RequirementKey[];
  /** The subset the tutor has to act on themselves, today. */
  needsAttention: RequirementKey[];
  verifiedCount: number;
  complete: boolean;
  /**
   * Flip `Tutor.verified` to true — now, and only now.
   *
   * True on exactly the transition: complete AND not already verified. Feed the
   * result of that write back in as `alreadyVerified` and this is false, which
   * is what stops a second welcome email on the next page load.
   */
  shouldMarkVerified: boolean;
  /** One sentence for the top of the checklist. */
  summary: string;
};

/**
 * The sentence a tutor sees when a reviewer rejected something and left no
 * note. It should never happen — the admin form requires a note — but a blank
 * red row tells the tutor only that they are stuck.
 */
export const MISSING_REASON_FALLBACK =
  "This was not accepted. Our team has not left a reason — please contact support and we will explain.";

function stateFromStatus(status: string): RequirementState {
  switch (status.trim().toLowerCase()) {
    case "approved":
      return "verified";
    case "rejected":
    case "more-needed":
      return "needs-attention";
    case "under-review":
    case "reviewing":
      return "under-review";
    case "pending":
      return "submitted";
    default:
      /**
       * An unrecognised status means our data drifted, not that the tutor did
       * something wrong. `under-review` is the least harmful of the five: it
       * tells them somebody is on it, which is true — somebody is about to have
       * to look at why this row says what it says. Reading it as `verified`
       * would let a bad row complete verification, and reading it as
       * `needs-attention` would show a red row with nothing to fix.
       */
      return "under-review";
  }
}

/**
 * The newest review row for a key.
 *
 * Newest wins because a re-upload after a rejection is a new row beside the old
 * one. Taking the first, or the rejected one, would leave a tutor who has
 * already fixed the problem still staring at the rejection — the plan's own
 * test ("re-upload works in one action") is unreachable otherwise.
 *
 * Rows without a date fall back to array order, last wins, which is the order
 * the query returns them in.
 */
function latestReview(reviews: readonly ReviewRow[], key: RequirementKey): ReviewRow | null {
  let best: ReviewRow | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const row of reviews) {
    if (row.key !== key) continue;
    const at = row.submittedAt ? row.submittedAt.getTime() : Number.NEGATIVE_INFINITY;
    if (best === null || at >= bestAt) {
      best = row;
      bestAt = at;
    }
  }
  return best;
}

function resolveRequirement(key: RequirementKey, input: VerificationInput): RequirementVerdict {
  const label = REQUIREMENT_LABELS[key];
  const review = latestReview(input.reviews, key);
  const needsReviewer = REVIEWED_REQUIREMENTS.includes(key);

  if (review) {
    const state = stateFromStatus(review.status);
    const note = review.decisionNote?.trim();
    return {
      key,
      label,
      state,
      reason: state === "needs-attention" ? note || MISSING_REASON_FALLBACK : null,
      awaitingReviewer: state === "submitted" || state === "under-review",
    };
  }

  if (!input.provided[key]) {
    return { key, label, state: "not-started", reason: null, awaitingReviewer: false };
  }

  /**
   * Supplied, with nobody having ruled on it. For a reviewed requirement that
   * is `submitted` — the queue has it. For everything else the tutor's own word
   * is the verification, so it is done.
   */
  return {
    key,
    label,
    state: needsReviewer ? "submitted" : "verified",
    reason: null,
    awaitingReviewer: needsReviewer,
  };
}

export function resolveVerification(input: VerificationInput): VerificationVerdict {
  const requirements = REQUIREMENTS.map((key) => resolveRequirement(key, input));

  const outstanding = requirements.filter((r) => r.state !== "verified").map((r) => r.key);
  const needsAttention = requirements.filter((r) => r.state === "needs-attention").map((r) => r.key);
  const verifiedCount = requirements.length - outstanding.length;
  const complete = outstanding.length === 0;

  return {
    requirements,
    outstanding,
    needsAttention,
    verifiedCount,
    complete,
    shouldMarkVerified: complete && !input.alreadyVerified,
    summary: summarise({
      complete,
      verifiedCount,
      total: requirements.length,
      needsAttention,
      requirements,
    }),
  };
}

function summarise(args: {
  complete: boolean;
  verifiedCount: number;
  total: number;
  needsAttention: RequirementKey[];
  requirements: RequirementVerdict[];
}): string {
  if (args.complete) return "You are verified. Students can see your profile and send you requests.";

  if (args.needsAttention.length > 0) {
    const names = args.needsAttention.map((key) => REQUIREMENT_LABELS[key].toLowerCase());
    return args.needsAttention.length === 1
      ? `${capitalise(names[0])} needs your attention. The reason is below.`
      : `${args.needsAttention.length} items need your attention: ${names.join(", ")}.`;
  }

  const waiting = args.requirements.filter((r) => r.awaitingReviewer).length;
  if (waiting > 0 && args.verifiedCount + waiting === args.total) {
    return `Everything is in. ${waiting === 1 ? "One item is" : `${waiting} items are`} with our team for checking.`;
  }

  return `${args.verifiedCount} of ${args.total} done. Finish the rest to start receiving student requests.`;
}

const capitalise = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/* -------------------------------------------------------------------------- */
/* From stored rows to the input above                                        */
/* -------------------------------------------------------------------------- */

/** The three requirements satisfied by an uploaded file a reviewer rules on. */
export const DOCUMENT_REQUIREMENTS: readonly RequirementKey[] = ["id-front", "id-back", "degree"];

/** Shorter than this and the introduction is a placeholder, not an introduction. */
export const INTRO_MIN_LENGTH = 120;

/**
 * What the nine requirements are read from, however the caller loaded it.
 *
 * The tutor's own checklist and the admin's decision both build their input
 * through `verificationInputFrom`, so "is this tutor done?" has one answer.
 * Before this, the admin side counted ANY approved document as verified while
 * the tutor's page asked for all nine — one approved degree opened the request
 * feed with no ID ever checked.
 */
export type VerificationFacts = {
  tutor: {
    avatarUrl: string | null;
    bio: string | null;
    about: string | null;
    /** `Tutor.approved`: the profile review, which is the check on qualification details. */
    approved: boolean;
    verified: boolean;
    profile?: { metadata: unknown } | null;
  };
  /** `TutorVerification` rows, any kind and any order; only the three document kinds count. */
  documents: ReadonlyArray<{ kind: string; status: string; decisionNote: string | null; createdAt: Date }>;
  subjectCount: number;
  availabilityCount: number;
  hasBankAccount: boolean;
};

export function verificationInputFrom(facts: VerificationFacts): VerificationInput {
  const { tutor, documents } = facts;
  const metadata = (tutor.profile?.metadata ?? {}) as { qualifications?: unknown };
  const hasQualifications = Array.isArray(metadata.qualifications) && metadata.qualifications.length > 0;
  const intro = (tutor.bio ?? tutor.about ?? "").trim();

  const reviews: ReviewRow[] = documents
    .filter((row) => DOCUMENT_REQUIREMENTS.includes(row.kind as RequirementKey))
    .map((row) => ({
      key: row.kind as RequirementKey,
      status: row.status,
      decisionNote: row.decisionNote,
      submittedAt: row.createdAt,
    }));

  /**
   * Qualification DETAILS are typed, not uploaded, so there is no document row
   * to carry a decision — but the rules list them as reviewer-checked, because
   * they are. The human check on them IS the profile review, so that is what
   * is reported: approved once the profile is approved, waiting until then.
   */
  if (hasQualifications) {
    reviews.push({
      key: "qualifications",
      status: tutor.approved ? "approved" : "pending",
      decisionNote: null,
      submittedAt: new Date(0),
    });
  }

  const hasDocument = (kind: RequirementKey) => documents.some((row) => row.kind === kind);
  return {
    reviews,
    provided: {
      "id-front": hasDocument("id-front"),
      "id-back": hasDocument("id-back"),
      degree: hasDocument("degree"),
      qualifications: hasQualifications,
      subjects: facts.subjectCount > 0,
      photo: Boolean(tutor.avatarUrl),
      intro: intro.length >= INTRO_MIN_LENGTH,
      availability: facts.availabilityCount > 0,
      "bank-details": facts.hasBankAccount,
    },
    alreadyVerified: tutor.verified,
  };
}

/**
 * Is the NEWEST id-front, id-back and degree row each approved?
 *
 * The reviewer-checked evidence, complete. This is what publishes a profile:
 * a reviewer has seen who the tutor is and what they hold. Newest wins, as
 * everywhere else here, so a pending re-upload holds publication back.
 */
export function documentsApproved(input: VerificationInput): boolean {
  return DOCUMENT_REQUIREMENTS.every(
    (key) => latestReview(input.reviews, key)?.status.trim().toLowerCase() === "approved",
  );
}
