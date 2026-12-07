"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { addStudioObserver, type ObserverResult } from "@/lib/studio/provision";
import { DOORS_OPEN_MINUTES_BEFORE, GRACE_MINUTES_AFTER } from "@/lib/studio/tokens";

import { requireCapability } from "../_lib/access";
import { mutate } from "../_lib/audit";

/**
 * Watching a live classroom from the console — adminplan.md Phase 11.
 *
 * `addStudioObserver` is the only thing in the product that writes a
 * `role: "staff"` participant row, and until this existed it had no caller, so
 * every piece of machinery downstream of it was built and unreachable: the
 * `grant.invisible` `AccessLog` write in `join.ts`, the lobby's rule that an
 * observer never knocks, `canPublish: false` for an invisible grant, and the
 * wall's own observer count.
 *
 * `"use server"` means this file may export async functions and NOTHING else —
 * no constant, no type, no schema. `page-exports.test.ts` enforces it.
 *
 * ## Why the capability is re-read here
 *
 * The page gates on `classroom.watch` when it renders. This is a separate HTTP
 * request that anybody who has ever loaded the page can replay with whatever
 * `roomId` they like, so the gate runs again — and `requireCapability` answers
 * a 404 rather than a 403, because a 403 would confirm the action exists.
 *
 * ## Why the outcome travels in the query string
 *
 * One `<form>`, no client component, and the wall keeps working with
 * JavaScript off. The success path never uses it: a granted watch redirects
 * into the classroom.
 */

const BOARD = "/admin/studio";

/**
 * What each refusal says to the operator.
 *
 * Written for the person holding the mouse: each one names the thing they can
 * act on, and none of them is "an unexpected error occurred" — which is what a
 * thrown server action reaches them as.
 */
const REFUSAL: Record<Extract<ObserverResult, { ok: false }>["reason"], string> = {
  "no-room": "That classroom no longer exists, so there is nothing to watch.",
  "no-user":
    "Your admin sign-in is not linked to a user account yet, and a classroom seat has to belong to one. Ask an owner to create your staff record.",
  // From the constants `decideJoin` applies, so the sentence cannot outlive the rule.
  closed: `That classroom is closed. A room accepts observers from ${DOORS_OPEN_MINUTES_BEFORE} minutes before the class until ${GRACE_MINUTES_AFTER} minutes after it should have ended.`,
  "not-migrated": "The Studio tables are not migrated on this environment.",
  "already-visible":
    "You have already joined this class visibly, so you cannot watch it invisibly — the room has seen you.",
};

/**
 * Put yourself in a room as an invisible observer, then go there.
 *
 * Invisible is not a parameter. A visible staff member in a lesson is a
 * different act with a different effect on the people in it — the tutor sees
 * them arrive and teaches differently — so it is not something to be selected
 * by a payload this function was handed. The visible drop-in is
 * `joinStudioRoomAction` — its own button, capability and audit verb
 * (`studio.join`). The door between the two opens one way: a watcher can step
 * into the open there, but a seat the room has seen is never hidden again, so
 * `already-visible` comes back here as a refusal.
 */
export async function watchStudioRoomAction(formData: FormData): Promise<void> {
  const staff = await requireCapability("classroom.watch");
  const roomId = String(formData.get("roomId") ?? "");

  /**
   * The cutover owner, refused BEFORE the transaction rather than inside it.
   *
   * Its `env:` id has no `User` row, so the seat's foreign key fails, and by
   * the time `addStudioObserver` turns that into "no-user" Postgres has
   * aborted the transaction — the audit insert after it fails, and the
   * operator gets a thrown error instead of this sentence. Refusing early
   * costs no audit row: inside, the rollback took it anyway.
   * `joinStudioRoomAction` refuses it the same way.
   */
  if (staff.userId.startsWith("env:")) {
    redirect(`${BOARD}/?watch=${encodeURIComponent(REFUSAL["no-user"])}`);
  }

  /**
   * The row and the audit entry in one transaction.
   *
   * This is the half of §5.4's rule that `join.ts` cannot keep: it writes an
   * `AccessLog` row when an observer ARRIVES, and an observer who is granted a
   * seat and never opens the page would otherwise leave no trace of anybody
   * having decided to watch a particular family's lesson. Invisible to the
   * room, never invisible to the audit — including when it comes to nothing.
   *
   * A refusal from `addStudioObserver` is recorded too, rather than returning
   * early and writing nothing. It is one code path instead of two, and "ops
   * tried to watch this class and the door was shut" is a fact worth the row.
   */
  const grant = await mutate({
    action: "studio.observe",
    entityType: "StudioRoom",
    entityId: roomId,
    metadata: { invisible: true },
    run: (tx) => addStudioObserver(roomId, staff.userId, { invisible: true }, tx),
  });

  if (!grant.ok) {
    redirect(`${BOARD}/?watch=${encodeURIComponent(REFUSAL[grant.reason])}`);
  }

  // So the count beside that row is right when they come back out of it.
  revalidatePath(BOARD);
  redirect(`/studio/${grant.sessionId}/`);
}
