"use server";

import { prisma } from "@/lib/db";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";
import { catalogue } from "@/lib/studio/paper-catalogue";
import { toStudentPayload } from "@/lib/studio/pastpaper";
import type { Markscheme, PaperQuestion, StudentQuestion } from "@/lib/studio/pastpaper";
import {
  type Entitlement,
  freeEntitlement,
  maySeeMarkscheme,
  paperAllowance,
} from "@/lib/tutor/subscription";

import { loadEntitlement } from "../../tutor/_lib/subscription-data";
import { tutorScope } from "../../tutor/_lib/t3-data";

/**
 * Past-paper mode's writes, and the one read that must never answer a student.
 *
 * ## Why the markscheme has its own action
 *
 * A `"use server"` module is a public POST endpoint, so the only thing
 * standing between a student and a markscheme is the role check in
 * `loadMarkschemeAction`. That is deliberate and it is the whole design: there
 * is exactly one function in the codebase that returns markscheme bytes, it
 * re-reads the caller from the session on every call, and it answers nobody
 * whose participant row says `role === "tutor"` is false.
 *
 * The alternative — one action returning `{ question, markscheme }` and the
 * client deciding what to render — puts the answers in the student's browser
 * and leaves a UI condition as the only thing hiding them. Devtools defeat a
 * UI condition.
 *
 * ## What goes on the wire
 *
 * Nothing, from here. These actions return data to the **tutor's** browser,
 * which then publishes a `"paper"` frame. The frame a student receives is
 * built by `toStudentPayload`, and `releaseMarkschemeAction` is the only path
 * that produces a markscheme frame — at the moment the tutor presses the
 * button, never earlier and never as a flag on something already sent.
 *
 * ## Refusals are silent
 *
 * `null` or `[]`, exactly as the rest of `actions.ts` returns `void`: a caller
 * probing room ids learns nothing from the response, and the legitimate client
 * has nothing useful to do with a reason.
 *
 * ## The plan gate, and why this file has one when the rest of the Studio does not
 *
 * Teaching tools ship free — notes, attendance, homework, reports, the board,
 * the chat, the recap. None of them is gated anywhere, because each one either
 * produces a renewal or pays IBGram a commission.
 *
 * A licensed IB past-paper library is the one thing in here IBGram is **billed
 * for**, per seat, and charging for content we are charged for is a different
 * question from charging for lesson notes. So:
 *
 *  - `listPaperQuestionsAction` returns `paperAllowance(entitlement)` questions.
 *    Free sees a couple. Not zero: a locked door with nothing behind it
 *    converts nobody, and a tutor who cannot see what the library IS cannot
 *    decide whether it is worth paying for.
 *  - `openPaperAction` will only put a question from that same slice on the
 *    board. The ids are sequential and guessable, so a limit the list obeys
 *    and the open does not would be decoration.
 *  - `loadMarkschemeAction` and `releaseMarkschemeAction` refuse outright
 *    without `maySeeMarkscheme`. **The bytes never leave the server**, not even
 *    to be rendered hidden behind a Pro notice — a markscheme in the tutor's
 *    browser is a markscheme devtools can read, and the thing being licensed is
 *    the answer.
 *
 * The gate reads the plan from the signed-in tutor and every uncertain answer
 * is the free plan — see `planOf`.
 *
 * The role gate below is a different question and stays either way: a
 * markscheme is withheld from the STUDENT until the tutor releases it, which is
 * about who is being taught, not about who is paying.
 */

/** Ids are compared against our own catalogue, but they still arrive from a POST. */
const MAX_ID_LENGTH = 128;

/**
 * The participant row for this user in this room, if they are the tutor.
 *
 * The shared `participantOf` (a removed seat is no seat), narrowed, because every
 * action in this file is tutor-only and a single gate is one thing to get
 * right rather than four.
 *
 * `invisible` is excluded as well as non-tutor roles. An invisible observer is
 * ops watching a lesson; the markscheme is not theirs, and an unseen presence
 * able to release answers into a room would be a larger power than watching
 * it. The same rule `endStudioAction` applies, restated because this is a
 * separate entry point.
 *
 * Wrapped against the not-migrated codes so a database without the Phase 11
 * tables makes these actions refuse rather than throw.
 */
async function tutorOf(roomId: string) {
  if (typeof roomId !== "string" || !roomId || roomId.length > MAX_ID_LENGTH) return null;

  try {
    const participant = await participantOf(roomId);
    if (!participant || participant.role !== "tutor" || participant.invisible) return null;
    return participant;
  } catch (error) {
    if (isStudioNotMigrated(error)) return null;
    throw error;
  }
}

function validId(questionId: unknown): string | null {
  if (typeof questionId !== "string") return null;
  const id = questionId.trim();
  return id && id.length <= MAX_ID_LENGTH ? id : null;
}

/**
 * What the signed-in tutor's plan allows.
 *
 * Every uncertain answer is the free plan, and it never throws. A tutor row
 * that has gone, a subscription table that has not been migrated, a database
 * that is down — all of them land on free. Failing open would hand out content
 * IBGram pays a licence for; throwing would take past-paper mode down in the
 * middle of a lesson over a question nobody asked.
 */
async function planOf(): Promise<Entitlement> {
  try {
    const scope = await tutorScope();
    return scope ? await loadEntitlement(scope) : freeEntitlement();
  } catch {
    return freeEntitlement();
  }
}

/**
 * The picker's catalogue.
 *
 * Tutor-only, and fetched rather than imported: `paper-catalogue.ts` is
 * `server-only` precisely so that the markschemes beside these questions are
 * never in a browser bundle. A student who POSTs this gets an empty list — not
 * because the questions are secret, but because enumerating the catalogue is
 * not something their side of the room does.
 *
 * Returns `PaperQuestion`, which has no markscheme field. The tutor hints come
 * with it; they are the tutor's.
 *
 * Cut to `paperAllowance` on the way out rather than filtered in the client:
 * the questions a free tutor may not see are never serialised at all.
 * `paperAllowance` is `Infinity` on Pro, so the slice is the whole catalogue
 * and there is no branch here to get backwards.
 */
export async function listPaperQuestionsAction({
  roomId,
}: {
  roomId: string;
}): Promise<PaperQuestion[]> {
  const tutor = await tutorOf(roomId);
  if (!tutor) return [];

  return previewFor(await planOf());
}

/**
 * The questions this plan may have, in catalogue order.
 *
 * One function for both the list and the open, because a limit the list obeys
 * and the open does not is decoration. Question ids are `phy-hl-01`,
 * `phy-hl-02`, … — guessable in a single attempt — so a free tutor who can
 * open any id they can spell has no preview limit at all, whatever the list
 * returned. The order is `QUESTIONS` as declared, so the questions a tutor
 * can see are exactly the ones they can open.
 */
async function previewFor(entitlement: Entitlement): Promise<PaperQuestion[]> {
  const questions = await catalogue.questions();
  return questions.slice(0, paperAllowance(entitlement));
}

/**
 * Put a question on the board.
 *
 * Returns the **student** payload — the projection, built here on the server —
 * and writes the same bytes to the event stream. The tutor's browser publishes
 * what it is given rather than composing a frame itself, so there is no client
 * code anywhere that assembles a question payload and could be edited into
 * assembling a markscheme with it.
 *
 * The `paper.open` row is the evidence that this question was taught in this
 * lesson. §5.7.8 chose not to record video; this stream is what replaces it.
 */
export async function openPaperAction({
  roomId,
  questionId,
}: {
  roomId: string;
  questionId: string;
}): Promise<StudentQuestion | null> {
  const id = validId(questionId);
  if (!id) return null;

  const tutor = await tutorOf(roomId);
  if (!tutor) return null;

  /**
   * Inside the allowance, or nothing.
   *
   * The same slice the list returns, so this refuses nothing the tutor could
   * have clicked — the panel only ever holds ids `listPaperQuestionsAction`
   * gave it. What it refuses is a hand-written POST for `phy-hl-37`.
   *
   * `catalogue.question` is not called until the id has passed, so a refused
   * open reads nothing.
   */
  const preview = await previewFor(await planOf());
  if (!preview.some((candidate) => candidate.id === id)) return null;

  const question = await catalogue.question(id);
  if (!question) return null;

  const payload = toStudentPayload(question);

  try {
    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: tutor.userId,
        kind: "paper.open",
        // The projection, not the catalogue row: the event stream is read back
        // by admin screens, and a markscheme in a Json column is a second copy
        // to leak. There is nothing to strip because nothing was added.
        payload: { source: catalogue.id, question: payload },
      },
    });
  } catch (error) {
    if (!isStudioNotMigrated(error)) throw error;
  }

  return payload;
}

/**
 * The markscheme, for the tutor's eyes.
 *
 * The single function in the codebase that returns one. It writes nothing:
 * reading the markscheme is not an event in the lesson, and a row per glance
 * would bury the row that matters — the release.
 *
 * The plan is checked **before** `catalogue.markscheme` is called, so a free
 * tutor's request does not so much as read the answer off disk. The UI shows
 * `upgradeLine("past-papers")` where the markscheme would be; this returns the
 * same silent `null` as every other refusal in this file.
 */
export async function loadMarkschemeAction({
  roomId,
  questionId,
}: {
  roomId: string;
  questionId: string;
}): Promise<Markscheme | null> {
  const id = validId(questionId);
  if (!id) return null;

  const tutor = await tutorOf(roomId);
  if (!tutor) return null;

  if (!maySeeMarkscheme(await planOf())) return null;

  return catalogue.markscheme(id);
}

/**
 * Release the markscheme to the student, now.
 *
 * Returns the markscheme so the tutor's browser can publish it as a `release`
 * frame. Server-authored rather than re-broadcast from whatever the client
 * happens to be holding, so the bytes a student receives are the bytes the
 * server decided to send at the moment the server was asked.
 *
 * The `paper.release` row records the questionId and the time, **not the
 * markscheme text**. The question of a dispute is "were the answers released,
 * and when" — which a timestamp answers — and storing the text would put a
 * copy of every markscheme in a table that half a dozen admin screens read.
 */
export async function releaseMarkschemeAction({
  roomId,
  questionId,
}: {
  roomId: string;
  questionId: string;
}): Promise<Markscheme | null> {
  const id = validId(questionId);
  if (!id) return null;

  const tutor = await tutorOf(roomId);
  if (!tutor) return null;

  // The same gate as the read, restated rather than inferred: this is a second
  // entry point, and a release is the one that puts the answer in front of a
  // student. A free tutor releases nothing, because they hold nothing.
  if (!maySeeMarkscheme(await planOf())) return null;

  const markscheme = await catalogue.markscheme(id);
  if (!markscheme) return null;

  try {
    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: tutor.userId,
        kind: "paper.release",
        payload: { source: catalogue.id, questionId: id, totalMarks: markscheme.totalMarks },
      },
    });
  } catch (error) {
    if (!isStudioNotMigrated(error)) throw error;
  }

  return markscheme;
}
