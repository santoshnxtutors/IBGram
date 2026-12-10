import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { PRO } from "@/lib/tutor/subscription";

/**
 * A markscheme is never in any payload served to a student.
 *
 * §T6 names this file and says it must never be deleted: *"a leaked markscheme
 * devalues the paper for every student at once."*
 *
 * ## Why this file is written the way it is
 *
 * A test that asserts `expect(payload.markscheme).toBeUndefined()` passes
 * forever and protects nothing. It is true of the payload as it stands, it
 * stays true while somebody changes the projection to `{ ...question }`, and
 * it is still true when the markscheme arrives under a different key or nested
 * one level down.
 *
 * So these tests attack the structure instead:
 *
 * - **the key set** of a student payload is asserted exactly, so a spread that
 *   lets a tenth field through fails here rather than in a lesson;
 * - the **catalogue's own markscheme text** is searched for, at any depth,
 *   through everything a student can receive — the question record, the
 *   projection, the encoded data-channel frame, and the receiver's state after
 *   parsing a crafted frame;
 * - the **naive implementation is run alongside** the real one, so the test
 *   shows the leak happening rather than describing it;
 * - the **server action** is called as a student, as an observer, as a
 *   stranger and signed out, because that action is the only code in the repo
 *   that returns markscheme bytes and its role check is the only thing
 *   standing in front of them.
 */

/* ------------------------------------------------------- the actions' world */

const findUnique = vi.fn();
const create = vi.fn();
let currentUser: { id: string } | null = { id: "tutor-user" };

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: (...args: unknown[]) => findUnique(...args) },
    studioEvent: { create: (...args: unknown[]) => create(...args) },
  },
}));

vi.mock("@/lib/auth/server", () => ({
  getServerUser: async () => currentUser,
}));

/**
 * This suite is not about billing — so the caller is simply on Pro.
 *
 * `paper-actions.ts` / `ops-actions.ts` now ask `loadEntitlement` whether the
 * tutor may see a markscheme or open a breakout. Without this mock that loader
 * reads `prisma.tutorSubscription`, which the stub below does not implement,
 * fails closed to the FREE plan exactly as designed, and every action under
 * test refuses — turning a correct paywall into seven mystery failures in a
 * file that has nothing to say about payment.
 *
 * Mocked at the loader rather than by adding a subscription row to the prisma
 * stub, so this file states its assumption in one line instead of hiding it in
 * fixture data. The paywall itself is covered by
 * `src/lib/tutor/__tests__/gates.test.ts`.
 */
vi.mock("@/app/(dashboard)/tutor/_lib/subscription-data", () => ({
  loadEntitlement: async () => ({
    plan: "pro",
    definition: PRO,
    source: "paid",
    renewsOn: null,
    inGrace: false,
    endingAt: null,
  }),
  loadSubscriptionRow: async () => null,
  countTemplates: async () => 0,
  countResources: async () => 0,
}));

/**
 * …and a tutor scope to hand it, because `planOf()` asks for one FIRST.
 *
 * `tutorScope()` reads `getServerUser()` and then `prisma.tutor.findFirst`.
 * Neither this file's user fixture (no `accountType`) nor its prisma stub (no
 * `tutor` delegate) satisfies it, so it returns null, `planOf` falls back to
 * the free plan and the entitlement mock above is never consulted. Mocking the
 * loader alone looks right and does nothing — the refusal happens one call
 * earlier.
 */
vi.mock("@/app/(dashboard)/tutor/_lib/t3-data", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  tutorScope: async () => ({
    tutorId: "tutor-1",
    userId: "tutor-user",
    displayName: "Sandbox Tutor",
    timezone: "Asia/Kolkata",
    currency: "INR",
    hourlyRate: "2500.00",
  }),
}));

const {
  EMPTY_VIEW,
  STUDENT_QUESTION_KEYS,
  applyFrame,
  encodeFrame,
  openFrame,
  parseFrame,
  releaseFrame,
  toStudentPayload,
} = await import("../pastpaper");
const { MARKSCHEMES, QUESTIONS, catalogue } = await import("../paper-catalogue");
const { listPaperQuestionsAction, loadMarkschemeAction, openPaperAction, releaseMarkschemeAction } =
  await import("@/app/(dashboard)/studio/[sessionId]/paper-actions");

type Question = (typeof QUESTIONS)[number];

/* ------------------------------------------------------------------- tools */

/** Every string anywhere in a value, however deeply nested. */
function deepStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) deepStrings(item, out);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepStrings(item, out);
  }
  return out;
}

/** Every key anywhere in a value, however deeply nested. */
function deepKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) deepKeys(item, out);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      deepKeys(item, out);
    }
  }
  return out;
}

/** Every award line and note in the whole catalogue — the bytes we are hunting. */
const EVERY_ANSWER: string[] = Object.values(MARKSCHEMES).flatMap((markscheme) => [
  ...markscheme.points.map((point) => point.text),
  ...(markscheme.note ? [markscheme.note] : []),
]);

/** Assert that nothing in `value`, at any depth, contains any answer text. */
function expectNoAnswers(value: unknown) {
  const haystack = deepStrings(value).join("\n");
  for (const answer of EVERY_ANSWER) {
    expect(haystack).not.toContain(answer);
  }
}

const first = QUESTIONS[0] as Question;
const firstMarkscheme = MARKSCHEMES[first.id]!;

beforeEach(() => {
  findUnique.mockReset();
  create.mockReset();
  currentUser = { id: "tutor-user" };
});

/* ------------------------------------------------------------------- shape */

describe("a question and its markscheme are never the same object", () => {
  it("no question in the catalogue has a key that could hold an answer", () => {
    /**
     * The failure this catches: somebody authors the next question as
     * `{ ...question, markscheme: {...} }` because it is convenient, and from
     * that moment the picker's client state holds every answer in the set.
     */
    const forbidden = new Set([
      "markscheme",
      "markschemes",
      "scheme",
      "answer",
      "answers",
      "solution",
      "solutions",
      "points",
      "totalmarks",
      "ms",
    ]);

    for (const question of QUESTIONS) {
      for (const key of deepKeys(question)) {
        expect(forbidden.has(key.toLowerCase()), `${question.id} carries "${key}"`).toBe(false);
      }
    }
  });

  it("no question record contains any answer text, at any depth", () => {
    // Searched against every markscheme in the catalogue, not just its own:
    // a copy-paste of the wrong answer into the wrong question is still a leak.
    for (const question of QUESTIONS) expectNoAnswers(question);
  });

  it("no call that returns a question also returns a markscheme", async () => {
    expectNoAnswers(await catalogue.questions());
    expectNoAnswers(await catalogue.question(first.id));
  });

  it("keeps the markschemes out of any browser bundle by being server-only", () => {
    /**
     * The outermost layer, and the one no runtime check can replace. If the
     * panel could import the catalogue directly, the markschemes would be in
     * the JavaScript the STUDENT downloads and every check below would be
     * decoration — their devtools would already have the file.
     */
    // From the project root rather than `import.meta.url`: under jsdom that
    // url is an http one and `readFileSync` refuses it.
    const source = readFileSync(join(process.cwd(), "src/lib/studio/paper-catalogue.ts"), "utf8");
    expect(source).toMatch(/import "server-only";/);
  });
});

/* -------------------------------------------------------------- projection */

describe("toStudentPayload is an allow-list, not a delete", () => {
  it("returns exactly the nine student fields and nothing else", () => {
    // The assertion that fails when the projection becomes a spread. Anything
    // added to `PaperQuestion` later stops here instead of flowing through.
    expect(Object.keys(toStudentPayload(first)).sort()).toEqual([...STUDENT_QUESTION_KEYS].sort());
  });

  it("drops the tutor's hint, so it is not an identity function", () => {
    const hinted = QUESTIONS.find((question) => question.tutorHint);
    expect(hinted, "no question in the catalogue has a tutorHint to drop").toBeTruthy();
    const payload = toStudentPayload(hinted!) as Record<string, unknown>;
    expect(payload.tutorHint).toBeUndefined();
    expect(deepStrings(payload)).not.toContain(hinted!.tutorHint);
  });

  it("drops a markscheme smuggled onto the question object", () => {
    // Structural typing means a variable with extra properties satisfies
    // `PaperQuestion`, so this is a case the projection genuinely has to
    // survive — a row from a future source, or a crafted frame.
    const smuggled = { ...first, markscheme: firstMarkscheme } as Question;
    const payload = toStudentPayload(smuggled);

    expect(deepKeys(payload)).not.toContain("markscheme");
    expectNoAnswers(payload);
  });

  it("drops a markscheme nested two levels down", () => {
    const smuggled = {
      ...first,
      meta: { cache: { markscheme: firstMarkscheme } },
    } as unknown as Question;

    expectNoAnswers(toStudentPayload(smuggled));
  });

  it("survives what a delete would have leaked", () => {
    /**
     * The failure mode spelled out in runnable form. `delete copy.markscheme`
     * is the implementation somebody reaches for, and it leaves the nested
     * copy exactly where it was.
     */
    const smuggled = {
      ...first,
      markscheme: firstMarkscheme,
      meta: { cache: { markscheme: firstMarkscheme } },
    } as unknown as Question;

    const naive = { ...(smuggled as unknown as Record<string, unknown>) };
    delete naive.markscheme;
    // The naive version still carries every answer, one level down.
    expect(deepStrings(naive).join("\n")).toContain(firstMarkscheme.points[0]!.text);

    // The projection does not, because it never copied a key it did not name.
    expectNoAnswers(toStudentPayload(smuggled));
  });

  it("has no flag a UI could be asked to respect", () => {
    // `released: true` with the bytes already sent is the leak this whole
    // design exists to avoid, so no such field may exist to be set.
    for (const key of Object.keys(toStudentPayload(first))) {
      expect(key).not.toMatch(/released|reveal|visible|show|hidden/i);
    }
  });

  it("is markscheme-free for every question in the catalogue", () => {
    for (const question of QUESTIONS) expectNoAnswers(toStudentPayload(question));
  });
});

/* -------------------------------------------------------------- the wire */

describe("what crosses the data channel", () => {
  it("carries no answer bytes in an open frame, for any question", () => {
    for (const question of QUESTIONS) {
      const encoded = encodeFrame(openFrame(question));
      expect(encoded).not.toContain("markscheme");
      for (const answer of EVERY_ANSWER) {
        // JSON-encode the needle too: the frame is escaped, so a raw compare
        // would silently pass on any answer containing a quote or a newline.
        expect(encoded).not.toContain(JSON.stringify(answer).slice(1, -1));
      }
    }
  });

  it("never puts a question and a markscheme in the same frame", () => {
    const frames = [openFrame(first), releaseFrame(firstMarkscheme), { t: "close" } as const];
    for (const frame of frames) {
      const keys = Object.keys(frame);
      expect(keys.includes("question") && keys.includes("markscheme")).toBe(false);
    }
  });

  it("gives a receiver nothing when a crafted open frame carries a markscheme", () => {
    /**
     * The attack a malicious or buggy peer would try: put the answers inside
     * the question of an open frame. `parseFrame` reads nine named fields, so
     * there is nowhere for them to land.
     */
    const crafted = {
      t: "open",
      question: { ...toStudentPayload(first), markscheme: firstMarkscheme },
    };
    const frame = parseFrame(crafted);

    expect(frame?.t).toBe("open");
    expectNoAnswers(frame);
  });

  it("leaves a student who received only open frames holding nothing", () => {
    const view = QUESTIONS.reduce(
      (current, question) => applyFrame(current, openFrame(question)),
      EMPTY_VIEW,
    );

    expect(view.markscheme).toBeNull();
    expect(view.question).not.toBeNull();
    expectNoAnswers(view);
  });

  it("only shows a markscheme once a release frame for that question arrives", () => {
    const opened = applyFrame(EMPTY_VIEW, openFrame(first));
    expect(opened.markscheme).toBeNull();

    const released = applyFrame(opened, releaseFrame(firstMarkscheme));
    expect(released.markscheme?.questionId).toBe(first.id);
  });

  it("ignores a release that arrives before any question", () => {
    expect(applyFrame(EMPTY_VIEW, releaseFrame(firstMarkscheme)).markscheme).toBeNull();
  });

  it("ignores a release for a question that is not the one open", () => {
    // A replayed or stale frame must not paint answers over a different
    // question — which is also what makes release per-question rather than a
    // mode the room gets stuck in.
    const other = QUESTIONS[1] as Question;
    const opened = applyFrame(EMPTY_VIEW, openFrame(other));

    expect(applyFrame(opened, releaseFrame(firstMarkscheme)).markscheme).toBeNull();
  });

  it("clears the released markscheme when the next question goes up", () => {
    const released = applyFrame(
      applyFrame(EMPTY_VIEW, openFrame(first)),
      releaseFrame(firstMarkscheme),
    );
    const next = applyFrame(released, openFrame(QUESTIONS[1] as Question));

    expect(next.markscheme).toBeNull();
    expectNoAnswers(next);
  });
});

/* ----------------------------------------------------------- the one action */

describe("loadMarkschemeAction answers the tutor and nobody else", () => {
  const asRole = (role: string, invisible = false) =>
    findUnique.mockResolvedValue({ userId: "u1", role, invisible });

  it("gives the tutor the markscheme", async () => {
    asRole("tutor");
    const markscheme = await loadMarkschemeAction({ roomId: "r1", questionId: first.id });
    expect(markscheme?.questionId).toBe(first.id);
  });

  it("gives a student nothing", async () => {
    asRole("student");
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: first.id })).toBeNull();
  });

  it("gives an invisible observer nothing", async () => {
    // Ops watching a lesson. An unseen presence that could read the answers,
    // or release them, is a larger power than watching.
    asRole("tutor", true);
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: first.id })).toBeNull();
  });

  it("gives somebody who is not in the room nothing", async () => {
    findUnique.mockResolvedValue(null);
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: first.id })).toBeNull();
  });

  it("gives a signed-out caller nothing, without touching the database", async () => {
    currentUser = null;
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: first.id })).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("refuses a student the catalogue and the release too", async () => {
    asRole("student");
    expect(await listPaperQuestionsAction({ roomId: "r1" })).toEqual([]);
    expect(await openPaperAction({ roomId: "r1", questionId: first.id })).toBeNull();
    expect(await releaseMarkschemeAction({ roomId: "r1", questionId: first.id })).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("writes no answers into the event stream when a question is opened", async () => {
    /**
     * `StudioEvent` is read back by admin screens, so a markscheme in that
     * Json column would be a second copy of the answers in a place nobody
     * thinks of as past-paper mode.
     */
    asRole("tutor");
    await openPaperAction({ roomId: "r1", questionId: first.id });

    const written = create.mock.calls[0]?.[0];
    expect(written?.data?.kind).toBe("paper.open");
    expectNoAnswers(written);
  });

  it("records that a markscheme was released, not what it said", async () => {
    asRole("tutor");
    const returned = await releaseMarkschemeAction({ roomId: "r1", questionId: first.id });

    // The tutor's browser gets the bytes to broadcast...
    expect(returned?.points.length).toBeGreaterThan(0);
    // ...and the row records the question and the time, nothing else.
    const written = create.mock.calls[0]?.[0];
    expect(written?.data?.kind).toBe("paper.release");
    expect(written?.data?.payload?.questionId).toBe(first.id);
    expectNoAnswers(written);
  });

  it("refuses an unknown question id instead of guessing", async () => {
    asRole("tutor");
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: "no-such-question" })).toBeNull();
    expect(await loadMarkschemeAction({ roomId: "r1", questionId: "" })).toBeNull();
  });
});
