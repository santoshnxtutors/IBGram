import "server-only";

import { MAX_GROUPS, breakoutRoomId } from "./breakout";
import { getProvider, providerRoomName } from "./provider";

/**
 * The provider names of every breakout a class could have opened.
 *
 * All of them rather than the ones the event stream says are open: ending or
 * removing from a room that was never created is a no-op at the provider, and
 * reading the stream first would mean a stream that failed to record a split
 * leaves a group talking after the class "ended".
 */
function breakoutProviderRooms(roomId: string): string[] {
  const names: string[] = [];
  for (let index = 1; index <= MAX_GROUPS; index += 1) {
    const id = breakoutRoomId(roomId, index);
    if (id) names.push(providerRoomName(id));
  }
  return names;
}

/** End every breakout of this class. Best effort: "already gone" is the goal. */
export async function endBreakoutRooms(roomId: string): Promise<void> {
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
