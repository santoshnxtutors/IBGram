import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerUser } from "@/lib/auth/server";
import { loginPath } from "@/lib/return-to";
import { joinStudio } from "@/lib/studio/join";

import { Classroom } from "./Classroom";
import { Refused } from "./Refused";
import { WaitingRoom } from "./WaitingRoom";

/**
 * The classroom. One route, both roles.
 *
 * There is deliberately no `/tutor/studio` and no `/student/studio`: the role
 * comes from the `StudioParticipant` row, never from the URL. Two routes would
 * mean two places deciding who may publish, and the second one is always the
 * one that gets it wrong — a student opening the tutor URL must be refused by
 * the same code that refuses a stranger, not by a different route's guard.
 *
 * ## The token is minted server-side, by `joinStudio`, and never put in a link
 *
 * Here, per render — and by `rejoinStudioAction` when the open classroom needs
 * a fresh one, which runs the same `joinStudio` against the caller's own
 * session rather than anything the browser sends. It lives five minutes
 * (`TOKEN_TTL_SECONDS`), is bound to one person AND one room, and carries the
 * publish and moderate rights as signed claims the SFU enforces.
 * A link somebody forwards to a friend is a link to this page, which re-runs
 * `decideJoin` against *their* session and refuses them.
 *
 * ## Why `force-dynamic`
 *
 * A cached render would serve one person's join token to the next visitor.
 * That is the whole reason, and it is why this is stated rather than inherited.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Classroom — IB Gram",
  robots: { index: false, follow: false },
};

export default async function StudioPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;

  const user = await getServerUser();
  if (!user?.id) {
    // Back here after signing in, rather than to a dashboard they then have to
    // navigate from — a student arriving on a class link is already late.
    // `loginPath` writes the `?returnTo=` the login page reads; `?next=` was
    // ignored, and the student landed on their dashboard.
    redirect(loginPath(`/studio/${sessionId}/`));
  }

  const result = await joinStudio(sessionId, user.id);

  if (!result.ok) {
    /**
     * One refusal is a DOOR, not a wall.
     *
     * `waiting-for-admission` resolves by itself the moment the tutor presses
     * a key, so it gets a page that knocks and then notices — not the static
     * `Refused` screen, which would leave a student sitting in front of a
     * sentence while nobody was ever told they had arrived.
     *
     * `roomId` is present on this refusal and on no other, deliberately; see
     * `JoinResult` in `src/lib/studio/join.ts` for why that is safe here and
     * is not safe for the rest.
     */
    if (result.reason === "waiting-for-admission" && result.roomId) {
      return (
        <WaitingRoom
          roomId={result.roomId}
          message={result.message}
          reportSessionId={user.accountType === "student" ? sessionId : undefined}
        />
      );
    }
    return <Refused reason={result.reason} message={result.message} role={user.accountType} />;
  }

  return (
    <Classroom
      token={result.token}
      url={result.url}
      expiresIn={result.expiresIn}
      roomId={result.roomId}
      // The class, not the room. The in-room lesson note, the attendance
      // confirmation and the recap all write against the `TeachingSession`,
      // and a room id would make each of them look it up again.
      sessionId={sessionId}
      role={result.role}
      canPublish={result.canPublish}
      canModerate={result.canModerate}
      displayName={[user.firstName, user.lastName].filter(Boolean).join(" ") || "Guest"}
      startsAt={result.startsAt}
      endsAt={result.endsAt}
    />
  );
}
