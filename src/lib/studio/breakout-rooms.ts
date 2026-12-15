import "server-only";

import { prisma } from "@/lib/db";

import { MAX_GROUPS, breakoutRoomId } from "./breakout";
import { getProvider, providerRoomName } from "./provider";

/**
 * The provider names of every breakout a class could have opened.
 *
 * All of them rather than the ones the event stream says are open: a recall
 * whose call to the provider failed leaves the stream saying closed and the
 * group still talking, and ending or removing from a room that was never
 * created is a no-op there.
 */
function breakoutProviderRooms(roomId: string): string[] {
  const names: string[] = [];
  for (let index = 1; index <= MAX_GROUPS; index += 1) {
    const id = breakoutRoomId(roomId, index);
    if (id) names.push(providerRoomName(id));
  }
  return names;
}

/**
 * Whether this class ever split into groups. Nearly none do.
 *
 * Nobody is given a token for a group until `breakout.open` is in the stream
 * (`joinBreakoutAction`), so no such row means nobody can be in one. A check
 * that fails answers yes: four calls for nothing are better than a group left
 * talking after End.
 */
async function everSplit(roomId: string): Promise<boolean> {
  try {
    const opened = await prisma.studioEvent.findFirst({ where: { roomId, kind: "breakout.open" }, select: { id: true } });
    return opened !== null;
  } catch {
    return true;
  }
}

/** End every breakout of this class. Best effort: "already gone" is the goal. */
export async function endBreakoutRooms(roomId: string): Promise<void> {
  if (!(await everSplit(roomId))) return;
  try {
    const provider = getProvider();
    await Promise.all(breakoutProviderRooms(roomId).map((name) => provider.endRoom(name).catch(() => undefined)));
  } catch {
    // No provider configured: there are no breakout rooms to end.
  }
}

/** Disconnect one person from every breakout of this class. Best effort. */
export async function removeFromBreakoutRooms(roomId: string, userId: string): Promise<void> {
  try {
    const provider = getProvider();
    await Promise.all(
      breakoutProviderRooms(roomId).map((name) => provider.removeParticipant(name, userId).catch(() => undefined)),
    );
  } catch {
    // No provider configured: nobody is connected anywhere.
  }
}
