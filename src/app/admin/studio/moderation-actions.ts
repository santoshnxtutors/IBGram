"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import {
  MODERATION_AUDIT,
  MODERATION_EVENT,
  type ModerationAction,
  checkModeration,
  moderationEventPayload,
  roomNoticeFor,
} from "@/lib/studio/admin-moderation";
import { BOARD_TOPIC, eraseFrame, noticeFrame } from "@/lib/studio/board";
import { MAX_GROUPS, breakoutRoomId } from "@/lib/studio/breakout";
import { endBreakoutRooms, removeFromBreakoutRooms } from "@/lib/studio/breakout-rooms";
import { getProvider, providerRoomName, readProviderConfig } from "@/lib/studio/provider";
import { addStudioObserver, type ObserverResult } from "@/lib/studio/provision";
import { DOORS_OPEN_MINUTES_BEFORE, GRACE_MINUTES_AFTER } from "@/lib/studio/tokens";

import { mutate } from "../_lib/audit";
import { can, getStaffContext, isUnmigratedSchemaError } from "../_lib/access";

import { JOIN_SHAPE } from "./join-shape";

/**
 * Ops reaching into a live lesson — adminplan.md Phase 11's moderation.
 *
 * The rules are in `src/lib/studio/admin-moderation.ts` and are unit-tested
 * there. This file is the wiring, plus the side effects that only make sense
 * here: telling the SFU, telling the live clients what happened and why,
 * writing the audit entry, and writing the room's own event so the lesson's
 * history makes sense afterwards.
 *
 * ## Why the capability is re-read here
 *
 * `requireCapability` runs when the page renders. A server action is a separate
 * HTTP request that anybody who has ever loaded the page can replay, with
 * whatever arguments they like — the arguments are not a form, they are a
 * payload. So permission is checked again, inside the action, against the
 * session; and `checkModeration` is handed the RESULT of that check rather
 * than anything the caller sent.
 *
 * ## Why every failure is quiet to the SFU and loud to the operator
 *
 * The LiveKit calls are wrapped: a participant who has already left, or a room
 * the provider has already reaped, makes `removeParticipant` throw, and that
 * is not a failure of the action — the person is out, which is what was asked
 * for. But the DB write is NOT swallowed. If the audit entry cannot be
 * written, the action must not be reported as done: an untraceable removal is
 * the one outcome this whole feature exists to prevent.
 */

export type ModerationResult = { ok: true } | { ok: false; message: string };

/**
 * LiveKit's REST client, or null when no provider is configured.
 *
 * Imported lazily for the reason `provider.ts` gives at length — a top-level
 * import drags the protobuf runtime into every module graph that reaches this
 * route. Node caches a resolved module, so the two call sites below cost one
 * resolve per process.
 */
async function roomService() {
  const config = readProviderConfig();
  if (!config) return null;
  const { RoomServiceClient } = await import("livekit-server-sdk");
  return new RoomServiceClient(
    // The REST API is https where clients connect over wss. Same host.
    config.url.replace(/^ws/, "http"),
    config.apiKey,
    config.apiSecret,
  );
}

/**
 * Put a frame into the live room, on the board's own topic.
 *
 * This is the half of moderation that the database cannot do. Deleting the
 * `board.snapshot` rows erases the RECORD; the strokes are also sitting in
 * every connected browser's memory, and until somebody tells those browsers,
 * the next thirty-second snapshot writes them straight back into the rows the
 * operator just deleted — which is what used to happen.
 *
 * `destinationIdentities` is how a mute notice reaches one person without
 * telling the class. Our LiveKit identity IS the user id (`provider.ts`
 * `issueToken`), so no lookup is needed. Omitted, the frame goes to everybody,
 * which is what an erase wants.
 */
async function tellTheRoom(
  providerRoomId: string,
  frame: string,
  toUserId: string | null,
): Promise<void> {
  // A room that was never provisioned at the provider has no live clients to
  // tell, and no amount of REST calls will produce any.
  if (!providerRoomId) return;

  try {
    const client = await roomService();
    if (!client) return;
    const { DataPacket_Kind } = await import("livekit-server-sdk");
    await client.sendData(
      providerRoomId,
      new TextEncoder().encode(frame),
      /**
       * Reliable. A dropped erase is the worst possible outcome of this
       * feature: the operator is told the board was cleared, the audit entry
       * says so, and the strokes are still on a child's screen.
       */
      DataPacket_Kind.RELIABLE,
      {
        topic: BOARD_TOPIC,
        ...(toUserId ? { destinationIdentities: [toUserId] } : {}),
      },
    );
  } catch {
    /**
     * Swallowed for the same reason as the provider calls below: a room the
     * provider has already reaped takes nobody's frame, and that is not a
     * failure of the action. The durable half — the deleted snapshots and the
     * audit entry — has already been written by the time an erase gets here.
     */
  }
}

/**
 * The class's provider room and every breakout it could have opened, as
 * `breakout-rooms.ts` lists them. Somebody in a group is not in the main room,
 * and a breakout that was never opened just refuses the call.
 */
function classProviderRooms(roomId: string, providerRoomId: string): string[] {
  // Never provisioned at the provider: nobody is connected anywhere.
  if (!providerRoomId) return [];
  const rooms = [providerRoomId];
  for (let index = 1; index <= MAX_GROUPS; index += 1) {
    const id = breakoutRoomId(roomId, index);
    if (id) rooms.push(providerRoomName(id));
  }
  return rooms;
}

/** The provider calls, isolated so one vendor failure cannot skip the audit. */
async function tellTheSfu(
  action: ModerationAction,
  roomId: string,
  providerRoomId: string,
  targetUserId: string | null,
): Promise<void> {
  // Breakouts are separate provider rooms: a person removed, or a class ended,
  // from the main room alone would carry on in their group.
  if (action === "remove" && targetUserId) await removeFromBreakoutRooms(roomId, targetUserId);
  if (action === "end") await endBreakoutRooms(roomId);

  const provider = getProvider();

  try {
    if (action === "remove" && targetUserId) {
      await provider.removeParticipant(providerRoomId, targetUserId);
      return;
    }

    if (action === "end") {
      await provider.endRoom(providerRoomId);
      return;
    }

    if (action === "mute" && targetUserId) {
      /**
       * Muting is not on the `StudioProvider` interface, deliberately: that
       * interface is four methods so a different SFU is four methods to
       * implement, and per-track muting is the most vendor-shaped thing in
       * here. Done directly, the same way the in-room path does it.
       */
      const client = await roomService();
      if (!client) return;
      const { TrackSource } = await import("livekit-server-sdk");
      // Each room on its own: somebody in a breakout is "not found" in the
      // main room, and that must not stop the search.
      for (const name of classProviderRooms(roomId, providerRoomId)) {
        try {
          const info = await client.getParticipant(name, targetUserId);
          for (const track of info.tracks) {
            if (track.source !== TrackSource.MICROPHONE || track.muted) continue;
            await client.mutePublishedTrack(name, targetUserId, track.sid, true);
          }
        } catch {
          continue;
        }

        /**
         * And tell them why, in the room they are in.
         *
         * A microphone that stops working is read as a bug: the person starts
         * clicking their own mic button, then apologises for a connection that
         * is fine. The notice goes to that one participant and to nobody else —
         * a mute announced to the class is a public reprimand, which is not
         * what was asked for.
         *
         * Like every provider call here it runs after the audit entry is
         * written, so a notice never goes out for a mute nobody recorded.
         */
        await tellTheRoom(name, noticeFrame(roomNoticeFor("mute")), targetUserId);
      }
    }

    /**
     * `remove` and `end` are told nothing on this channel, on purpose.
     *
     * Both disconnect the browser within milliseconds, so a frame racing the
     * disconnect would at best flash past. What those people actually see is
     * the refusal `decideJoin` gives them when they try to come back, which
     * is durable and is already written.
     *
     * `erase` is sent from `moderateStudioAction`, AFTER the transaction —
     * see the note there. It is not an SFU call in the sense this function
     * means: nothing about the media changes, which is why the live clients
     * were left out of it in the first place.
     */
  } catch {
    /**
     * Swallowed on purpose, and only here.
     *
     * Every one of these failures means the thing was already true — the
     * participant had left, the room was already reaped, the track was
     * already muted. Treating "they are already gone" as an error would make
     * an operator click Remove a second time on somebody who is not there.
     *
     * The audit entry was written BEFORE this function ran, because a
     * moderation action nobody can trace is the failure that actually matters.
     */
  }
}

/**
 * Mute, remove, end or erase — with a reason, against a named room.
 *
 * Returns a message rather than throwing, because every refusal here is
 * something an operator needs to read and act on, and a thrown error in a
 * server action reaches them as "an unexpected error occurred".
 */
export async function moderateStudioAction(input: {
  roomId: string;
  action: string;
  reason: string;
  targetUserId?: string | null;
}): Promise<ModerationResult> {
  const staff = await getStaffContext();
  if (!staff) return { ok: false, message: "Your session has expired. Sign in again." };

  // Re-read, not trusted from the page. See the note above.
  const canModerate = await can("studio.moderate");

  let room: { id: string; status: string; providerRoomId: string | null } | null = null;
  try {
    room = await prisma.studioRoom.findUnique({
      where: { id: input.roomId },
      select: { id: true, status: true, providerRoomId: true },
    });
  } catch (error) {
    // The repo's own matcher, which checks the CODE and never the message.
    // A Studio that is not migrated on this environment is not an outage and
    // must not read like one.
    if (isUnmigratedSchemaError(error)) {
      return { ok: false, message: "The Studio tables are not migrated on this environment." };
    }
    throw error;
  }

  const check = checkModeration({
    action: input.action,
    reason: input.reason,
    canModerate,
    targetUserId: input.targetUserId ?? null,
    actorUserId: staff.userId,
    roomStatus: room?.status ?? null,
  });

  if (!check.ok) return { ok: false, message: check.message };

  /**
   * The room is looked up BEFORE the permission check above and answered
   * AFTER it, which is the right way round: somebody without the capability
   * gets "not permitted" whether or not the room exists, so the refusal is
   * not a way to probe for live classes.
   */
  if (!room) return { ok: false, message: "That classroom no longer exists." };

  const payload = moderationEventPayload({
    action: check.action,
    reason: check.reason,
    targetUserId: check.targetUserId,
    actorUserId: staff.userId,
  });

  await mutate({
    action: MODERATION_AUDIT[check.action],
    entityType: "StudioRoom",
    entityId: room.id,
    // Recorded verbatim. `checkModeration` has already refused an empty or
    // token one, so this is never the "x" that makes an audit trail useless.
    reason: check.reason,
    before: { status: room.status },
    metadata: {
      studioAction: check.action,
      targetUserId: check.targetUserId,
      roomNotice: roomNoticeFor(check.action),
    },
    run: async (tx) => {
      /**
       * The room's own timeline, beside the joins and the board snapshots.
       *
       * Written in the SAME transaction as the audit entry so the two cannot
       * disagree. A class that stops at 16:52 with an audit entry and no room
       * event reads, from inside the product, as a crash.
       */
      await tx.studioEvent.create({
        data: {
          roomId: room.id,
          kind: MODERATION_EVENT[check.action],
          actorUserId: staff.userId,
          payload: payload as never,
        },
      });

      if (check.action === "end") {
        const endedAt = new Date();
        const { sessionId } = await tx.studioRoom.update({
          where: { id: room.id },
          data: { status: "ended", endedAt },
          select: { sessionId: true },
        });
        // The class's end, once, as `endStudio` stamps it — and everybody's
        // departure with it, or the attendance read shows them still in a
        // class that has ended.
        await tx.teachingSession.updateMany({ where: { id: sessionId, endedAt: null }, data: { endedAt } });
        await tx.studioParticipant.updateMany({ where: { roomId: room.id, leftAt: null }, data: { leftAt: endedAt } });
      }

      if (check.action === "remove" && check.targetUserId) {
        /**
         * `removed`, not `leftAt`.
         *
         * `decideJoin` refuses on `removed` and deliberately does NOT refuse
         * on `leftAt` — a tutor who pressed Leave to refill a glass of water
         * must be able to come back, and conflating the two once locked
         * people out of lessons their families had paid for. A removal is a
         * different fact and gets its own column.
         */
        await tx.studioParticipant.updateMany({
          where: { roomId: room.id, userId: check.targetUserId },
          data: { removed: true, leftAt: new Date() },
        });
      }

      if (check.action === "erase") {
        /**
         * The board snapshots ARE the record of what was taught — §5.7.8 is
         * that nothing is recorded, and the snapshots are what stands in its
         * place. Erasing is therefore destructive in a way the other three
         * are not, which is why the reason requirement is the same as for
         * ending a class and why the count is audited.
         */
        const erased = await tx.studioEvent.deleteMany({
          where: { roomId: room.id, kind: "board.snapshot" },
        });
        await tx.studioEvent.create({
          data: {
            roomId: room.id,
            kind: "moderation.erase.count",
            actorUserId: staff.userId,
            payload: { snapshots: erased.count } as never,
          },
        });
      }

      return { status: check.action === "end" ? "ended" : room.status };
    },
  });

  /**
   * The provider, AFTER the audit entry is durable. Before, a failed write
   * left a person removed or a class ended with no trace of who did it; now a
   * failed write stops here and nothing happened at all.
   */
  await tellTheSfu(check.action, room.id, room.providerRoomId ?? "", check.targetUserId);

  if (check.action === "erase") {
    /**
     * Now clear the live board — after the rows are gone and the audit entry
     * is durable, and in that order for a reason.
     *
     * Deleting the snapshots only erases the RECORD. The strokes are also in
     * every connected browser's memory, and `Board.tsx` writes a fresh
     * snapshot every thirty seconds from whatever it is holding — so until
     * the clients are told, the next tick puts the board straight back into
     * the rows that were just deleted, and the operator's erase quietly
     * un-does itself. That is the whole bug this frame fixes.
     *
     * After the transaction, not before: an erase cannot be undone by anybody
     * in the room, so wiping their boards for an action that then fails to
     * record would be the one outcome this feature exists to prevent — a
     * destructive act with no trace of who ordered it. The other three
     * actions now follow the same order (`tellTheSfu`).
     *
     * Every breakout too: a tutor visiting a group holds the board there, and
     * their next snapshot would write the strokes back.
     */
    for (const name of classProviderRooms(room.id, room.providerRoomId ?? "")) {
      await tellTheRoom(
        name,
        eraseFrame(roomNoticeFor("erase")),
        // Everybody. A board half-cleared is two people describing different
        // diagrams to each other.
        null,
      );
    }
  }

  revalidatePath("/admin/studio");
  return { ok: true };
}

export type JoinRoomResult = { ok: true; href: string } | { ok: false; message: string };

/** Worded for the person holding the mouse, as `watch-actions.ts` words its own. */
const JOIN_REFUSAL: Record<Extract<ObserverResult, { ok: false }>["reason"], string> = {
  "no-room": "That classroom no longer exists, so there is nothing to join.",
  "no-user":
    "Your admin sign-in is not linked to a user account yet, and a classroom seat has to belong to one. Ask an owner to create your staff record.",
  // From the constants `decideJoin` applies, so the sentence cannot outlive the rule.
  closed: `That classroom is closed. A room accepts staff from ${DOORS_OPEN_MINUTES_BEFORE} minutes before the class until ${GRACE_MINUTES_AFTER} minutes after it should have ended.`,
  "not-migrated": "The Studio tables are not migrated on this environment.",
  // Only an INVISIBLE request can get this answer (see addStudioObserver), so a
  // visible join never shows it. It is here because the type covers every
  // reason, and a missing key would be a blank refusal if that ever changed.
  "already-visible": "You are already in this class.",
};

/**
 * Step into a live class visibly — the wall's join, beside the invisible watch.
 *
 * `studio.moderate`, not `classroom.watch`. A visible staff seat can publish
 * (`decideJoin` grants it `canPublish`), so this puts an adult's voice into a
 * lesson between a tutor and a child: reaching into it, not watching it. The
 * conversations console draws the same line — observing is `convos.view`,
 * joining is `convos.send`.
 *
 * It returns where to go rather than calling `redirect()`, because it is
 * called from the moderation panel and a refusal belongs in that panel, next
 * to the reason the operator just typed.
 */
export async function joinStudioRoomAction(input: {
  roomId: string;
  reason: string;
}): Promise<JoinRoomResult> {
  const staff = await getStaffContext();
  if (!staff) return { ok: false, message: "Your session has expired. Sign in again." };

  // First, so somebody without it learns nothing about the room. Re-read for
  // the reason the note at the top of this file gives.
  if (!(await can("studio.moderate"))) {
    return {
      ok: false,
      message: "Joining a class visibly needs the same permission as moderating one, and you do not hold it.",
    };
  }

  const reason = (input.reason ?? "").trim();
  if (reason.length < JOIN_SHAPE.minReasonLength) {
    return {
      ok: false,
      message: `Say why you are joining, in at least ${JOIN_SHAPE.minReasonLength} characters. It is recorded against your name.`,
    };
  }

  /**
   * The cutover owner, refused BEFORE the transaction rather than inside it.
   *
   * `addStudioObserver` would catch the foreign-key failure and say "no-user",
   * but Postgres has already aborted the transaction by then, so the audit
   * insert that follows fails and the operator gets a thrown error instead of
   * this sentence.
   */
  if (staff.userId.startsWith("env:")) return { ok: false, message: JOIN_REFUSAL["no-user"] };

  const seat = await mutate({
    action: "studio.join",
    entityType: "StudioRoom",
    entityId: input.roomId,
    reason,
    metadata: { invisible: false },
    run: async (tx) => {
      const result = await addStudioObserver(input.roomId, staff.userId, { invisible: false }, tx);
      if (result.ok) {
        /**
         * Stepping out of an invisible watch into the open.
         *
         * `addStudioObserver` leaves an existing row alone so a second press
         * cannot reset somebody's attendance — which also means it cannot
         * change their visibility. Without this, an operator who had watched
         * invisibly would be sent back in hidden, unable to speak, by the
         * button that says otherwise.
         *
         * Only ever this direction. A visible seat is never made invisible
         * again: the room has already seen that person.
         */
        await tx.studioParticipant.updateMany({
          where: { roomId: input.roomId, userId: staff.userId, invisible: true },
          data: { invisible: false },
        });
      }
      return result;
    },
  });

  if (!seat.ok) return { ok: false, message: JOIN_REFUSAL[seat.reason] };

  // The wall's observer count drops by one when a watcher steps into the open.
  revalidatePath("/admin/studio");
  return { ok: true, href: `/studio/${seat.sessionId}/` };
}
