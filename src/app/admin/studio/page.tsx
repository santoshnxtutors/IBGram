import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { loadStudioWall } from "../_lib/studio";
import { loadStudioHealth } from "@/lib/studio/health";
import { PREFLIGHT_TONE } from "@/lib/studio/preflight";
import { lastPreflights } from "@/lib/studio/preflight-store";
import { Timestamp } from "../_ui/marks";
import { MetricRail, Panel } from "../_ui/page-shell";

import { ModerationControls } from "./ModerationControls";
import { StudioHealthPanel } from "./StudioHealthPanel";
import { watchStudioRoomAction } from "./watch-actions";

/**
 * The Studio wall — what is live right now.
 *
 * §5.7: "real presence, not inferred status". Phase 8's wall reads
 * `TeachingSession.status`, which is what somebody typed. This reads
 * `StudioParticipant`, which is who is actually in the room — and the gap
 * between those two is the thing ops needs to see.
 *
 * `classroom.watch` was already one of the 36 capabilities before Phase 11
 * existed; the plan reserved this door.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Studio — IBGram admin" };

export default async function AdminStudioPage({
  searchParams,
}: {
  /**
   * Only ever `?watch=`, carrying why the last Watch was refused. The outcome
   * comes back in the URL rather than through a client component so the wall
   * keeps working with JavaScript off — and a granted watch never uses it,
   * because it redirects into the classroom instead.
   */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("classroom.watch");

  /**
   * The wall and the health read are independent and neither may fail the
   * other: the wall reads OUR tables, the health read reaches LiveKit over
   * the public internet. `loadStudioHealth` never rejects — it returns a
   * reason per half — which is what makes this `all` safe.
   */
  const watchParam = (await searchParams).watch;
  const watchRefusal = Array.isArray(watchParam) ? watchParam[0] : watchParam;

  const [wall, health, mayModerate] = await Promise.all([
    loadStudioWall(),
    loadStudioHealth(),
    /**
     * Read once, here, rather than inside each row.
     *
     * `studio.moderate` is deliberately absent from every level baseline — an
     * operator who merely watches classrooms all day does not hold it — so on
     * most sessions this is false and the control is not rendered at all.
     * Hiding it is a courtesy, not the enforcement: the server action re-reads
     * the capability for itself, because a server action is an HTTP request
     * anybody who loaded this page can replay.
     */
    can("studio.moderate"),
  ]);

  /**
   * Each person's last device check, read once per page load — no polling.
   * `null` session: the wall wants their latest check, whichever class it was
   * for. ponytail: one indexed findFirst per person (up to WALL_CAP rooms of
   * people); batch into one DISTINCT ON query if the wall ever gets slow.
   */
  const preflights = await lastPreflights(
    [...new Set(wall.rows.flatMap((row) => row.present.map((person) => person.userId)))],
    null,
  );

  const live = wall.rows.filter((row) => row.present.length > 0);
  const silent = wall.rows.filter((row) => row.nobodyCame);
  const tutorMissing = wall.rows.filter(
    (row) => row.tutorMissingMinutes !== null && row.tutorMissingMinutes >= 5 && row.present.length > 0,
  );
  const studentMissing = wall.rows.filter((row) => row.studentMissingMinutes !== null && !row.nobodyCame);
  const unreadWhispers = wall.rows.reduce((sum, row) => sum + row.unreadWhispers, 0);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Teaching"
        title="Studio"
        description="Rooms open now, who is actually in them, and which classes nobody joined."
      />

      {!wall.provider.configured && (
        <p
          style={{
            margin: "0 0 12px",
            padding: "10px 12px",
            border: "1px solid var(--ac-line)",
            borderRadius: "var(--ac-radius)",
            background: "var(--ac-warn-50, var(--ac-surface))",
            fontSize: "var(--ac-text-xs)",
            color: "var(--ac-ink)",
          }}
        >
          {/* Said plainly rather than hidden: a Studio with no media provider
              that silently "opens" rooms is worse than one that refuses. */}
          {wall.provider.message}
        </p>
      )}

      {watchRefusal && (
        <p
          role="status"
          style={{
            margin: "0 0 12px",
            padding: "10px 12px",
            border: "1px solid var(--ac-danger)",
            borderRadius: "var(--ac-radius)",
            background: "var(--ac-danger-50)",
            fontSize: "var(--ac-text-xs)",
            color: "var(--ac-ink)",
          }}
        >
          {/* Truncated because it arrives from the query string, which anybody
              can rewrite. React escapes it; the cap stops a pasted novel from
              pushing the wall off the screen. */}
          {watchRefusal.slice(0, 200)}
        </p>
      )}

      {wall.unavailable ? (
        <AdminEmptyState
          title="The Studio migration has not run"
          detail="database/migrations/phase11/001-studio.sql creates StudioRoom, StudioParticipant and StudioEvent. Apply it, then run prisma generate."
        />
      ) : (
        <>
          <MetricRail
            metrics={[
              { label: "Rooms in view", value: wall.rows.length },
              { label: "Somebody present", value: live.length },
              { label: "Nobody joined", value: silent.length },
              { label: "Tutor missing 5m+", value: tutorMissing.length },
              { label: "Student not joined", value: studentMissing.length },
              { label: "Unread whispers", value: unreadWhispers },
            ]}
          />

          {wall.capped && (
            <p style={{ margin: "8px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
              Showing {wall.rows.length} of {wall.total} rooms — this list is capped, not complete.
            </p>
          )}

          {wall.rows.length === 0 ? (
            <AdminEmptyState
              title="No rooms in this window"
              detail="The wall shows rooms that are open or live, plus classes scheduled in the last three hours or the next one."
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "12px" }}>
              {wall.rows.map((row) => (
                <Panel key={row.roomId}>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "8px",
                      alignItems: "baseline",
                      justifyContent: "space-between",
                    }}
                  >
                    <h2 style={{ margin: 0, fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink)" }}>
                      {row.subject} — {row.tutorName}
                      {row.studentName ? ` with ${row.studentName}` : ""}
                    </h2>
                    <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      <Timestamp value={row.scheduledAt} /> · {row.durationMinutes} min · {row.status}
                    </span>
                  </div>

                  {/* The tutor asked the team something from inside the class.
                      Answered by watching invisibly and opening the private
                      channel, which is what marks it read. */}
                  {row.unreadWhispers > 0 && (
                    <p role="status" style={{ margin: "6px 0 0", fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-danger)" }}>
                      {row.unreadWhispers === 1
                        ? "1 unread whisper from the tutor — watch invisibly to read and answer it."
                        : `${row.unreadWhispers} unread whispers from the tutor — watch invisibly to read and answer them.`}
                    </p>
                  )}

                  <p style={{ margin: "6px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                    {row.present.length === 0 ? (
                      <span style={{ color: row.nobodyCame ? "var(--ac-danger)" : "var(--ac-ink-3)" }}>
                        {row.nobodyCame
                          ? "Nobody joined this class."
                          : "Nobody in the room yet."}
                      </span>
                    ) : (
                      <>
                        In the room:{" "}
                        {row.present
                          .map(
                            (p) =>
                              `${p.role} for ${p.minutesIn} min${p.connectionGrade ? ` (${p.connectionGrade} line)` : ""}`,
                          )
                          .join(", ")}
                      </>
                    )}
                    {row.tutorMissingMinutes !== null && row.tutorMissingMinutes >= 5 && (
                      <span style={{ color: "var(--ac-danger)" }}>
                        {" "}
                        · Tutor has not joined, {row.tutorMissingMinutes} minutes in.
                      </span>
                    )}
                    {row.studentMissingMinutes !== null && !row.nobodyCame && (
                      <span style={{ color: "var(--ac-danger)" }}>
                        {" "}
                        · Student has not joined, {row.studentMissingMinutes} minutes in.
                      </span>
                    )}
                    {/* Counted, never named. The names are in AccessLog, which
                        is where an observed room is accounted for. */}
                    {row.observerCount > 0 && (
                      <span style={{ color: "var(--ac-ink-3)" }}>
                        {" "}
                        · {row.observerCount} observer(s) watching
                      </span>
                    )}
                  </p>

                  {row.present.length > 0 && (
                    <ul
                      aria-label={`Device checks: ${row.subject} with ${row.tutorName}`}
                      style={{ margin: "6px 0 0", padding: 0, listStyle: "none", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
                    >
                      {row.present.map((person) => {
                        const check = preflights.get(person.userId);
                        const tone = check ? PREFLIGHT_TONE[check.worst] : null;
                        return (
                          <li key={person.userId} style={{ overflowWrap: "anywhere" }}>
                            <span style={{ textTransform: "capitalize" }}>{person.role}</span>:{" "}
                            {check && tone ? (
                              <>
                                <span aria-hidden="true" style={{ fontWeight: 600, color: tone.colour }}>
                                  {tone.mark}
                                </span>{" "}
                                <span className="sr-only">{tone.word}: </span>
                                {check.line} · <Timestamp value={check.at} />
                              </>
                            ) : (
                              <span style={{ color: "var(--ac-ink-3)" }}>No device check yet</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {/**
                    * Watching, on every row, for everybody who can see this
                    * page — `classroom.watch` is what the page itself gates
                    * on, so there is nothing further to hide behind.
                    *
                    * It is NOT conditioned on the clock here. The wall looks
                    * three hours back and an hour forward, which is wider
                    * than the join window, so a button that appeared only
                    * inside the window would be absent from most rows with no
                    * explanation. `addStudioObserver` refuses a closed room
                    * and says so in one sentence, which is the explanation.
                    */}
                  <form action={watchStudioRoomAction} style={{ marginTop: 10 }}>
                    <input type="hidden" name="roomId" value={row.roomId} />
                    <button
                      type="submit"
                      /**
                       * Named per row for a screen reader, because every
                       * button on this wall otherwise announces the same two
                       * words and the row it belongs to is only visible. The
                       * student is deliberately left out — their name is
                       * already on screen above, and a label is the one place
                       * a child's name does not need repeating.
                       *
                       * The visible words lead, so somebody driving the page
                       * by voice can say what they see.
                       */
                      aria-label={`Watch invisibly: ${row.subject} with ${row.tutorName}`}
                      style={{
                        minHeight: 36,
                        padding: "0 12px",
                        border: "1px solid var(--ac-line-strong)",
                        borderRadius: "var(--ac-radius-sm)",
                        background: "var(--ac-surface)",
                        color: "var(--ac-ink-2)",
                        fontSize: "var(--ac-text-xs)",
                        fontWeight: 600,
                      }}
                    >
                      {/* Named for what it does to the room, not for what it
                          does for the operator. "Watch" alone reads as
                          opening a preview; nobody in that lesson will be
                          told, and the label has to say so. */}
                      Watch invisibly
                    </button>
                  </form>

                  {/**
                    * Only where somebody is actually in the room.
                    *
                    * Every one of these acts on a live lesson, and three
                    * cannot be undone. Offering them on an empty room is an
                    * invitation to end a class that has not started — and a
                    * visible join into one would turn its "Nobody joined"
                    * into "staff", hiding the class this wall most needs to
                    * show.
                    */}
                  {mayModerate && row.present.length > 0 && (
                    <ModerationControls
                      roomId={row.roomId}
                      roomLabel={`${row.subject} with ${row.tutorName}`}
                      people={row.present.map((person) => ({
                        userId: person.userId,
                        role: person.role,
                      }))}
                    />
                  )}

                  {row.attendance.length > 0 && (
                    <p style={{ margin: "6px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      {/* A proposal, and labelled as one. Phase 8's attendance
                          action moves money, so nothing here is a verdict. */}
                      Suggested attendance:{" "}
                      {row.attendance
                        .map((a) => `${a.role} ${a.uncertain ? "— needs a human" : a.status}`)
                        .join(", ")}
                    </p>
                  )}
                </Panel>
              ))}
            </div>
          )}
        </>
      )}

      {/**
        * The media plane, under the wall.
        *
        * Below rather than above on purpose: the wall answers "which class is
        * in trouble", which is the question an operator opens this page with.
        * This answers "is it them or is it us", which is the second question
        * and only matters once the first has an answer.
        */}
      <StudioHealthPanel health={health} />
    </AdminShell>
  );
}
