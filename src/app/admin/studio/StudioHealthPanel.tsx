import { LOSSY_PERCENT, ROOM_DISPLAY_CAP, type StudioHealth } from "@/lib/studio/health";

import { Timestamp } from "../_ui/marks";
import { MetricRail, Panel } from "../_ui/page-shell";

/**
 * The media plane, as the platform console sees it.
 *
 * `src/lib/studio/health.ts` — 27 passing tests — has existed with no caller
 * at all. That is not harmless: it is a health panel that could not be read on
 * the one page an operator opens BECAUSE something is wrong. This is the
 * missing half.
 *
 * ## What it answers, and why each one earns its space
 *
 * The wall above this panel reads `StudioParticipant`, which is OUR record of
 * who joined. This reads the SFU, which is where the audio actually is. When a
 * student says "I can't hear my tutor", the question is which of those two
 * disagrees — and before this panel there was no way to ask from inside the
 * product.
 *
 *   - **Settling** is the one that resolves most support calls. A participant
 *     connected but not yet publishing is a microphone permission prompt the
 *     person has not answered, or a NAT traversal still in progress. It looks
 *     identical to "joined and fine" in our own tables.
 *   - **Recording** is an assertion, not a statistic. §5.7.8 is that nothing
 *     is recorded and the token sets `recorder: false`, so any number above
 *     zero means something is recording children's lessons that nobody in
 *     this product asked for. It is rendered as a FINDING at any non-zero
 *     value, in danger, with the room named.
 *   - **Connection grades** measure ISPs, platform-wide. There is deliberately
 *     no per-person figure anywhere in `health.ts` and none is added here:
 *     the obvious "improvement" to a panel like this is a worst-offenders
 *     list, and that one is somebody's livelihood.
 *
 * ## Nothing here throws
 *
 * Every branch renders a sentence. `loadStudioHealth` returns reasons rather
 * than rejecting — "no credentials", "unreachable", "timed out", "not
 * migrated" are all strings — and a panel that 500s the console during an
 * outage is worse than no panel, because the failure is invisible until the
 * exact moment it matters.
 */

const num = (value: number): string => new Intl.NumberFormat("en-IN").format(value);

function Degraded({ reason }: { reason: string }) {
  return (
    <p
      style={{
        margin: 0,
        padding: "10px 12px",
        fontSize: "var(--ac-text-xs)",
        color: "var(--ac-ink-2)",
      }}
    >
      {reason}
    </p>
  );
}

export function StudioHealthPanel({ health }: { health: StudioHealth }) {
  const { media, grades, network } = health;

  return (
    <section style={{ marginTop: 20 }}>
      <h2 className="ac-section" style={{ margin: "0 0 10px" }}>
        MEDIA PLANE
      </h2>

      {media.ok ? (
        <>
          <MetricRail
            metrics={[
              { label: "Live rooms", value: num(media.liveRooms) },
              // The SFU holding rooms open with nobody inside is normal in
              // small numbers and a leak in large ones, so the label says
              // which of the two this is rather than leaving a bare figure.
              {
                label: media.idleRooms > media.liveRooms ? "Idle rooms (more than live)" : "Idle rooms",
                value: num(media.idleRooms),
              },
              { label: "Connected", value: num(media.participants) },
              { label: "Publishing", value: num(media.publishers) },
              {
                label: media.settling > 0 ? "Settling (not yet publishing)" : "Settling",
                value: num(media.settling),
              },
            ]}
          />

          {media.recordingRooms > 0 && (
            <p
              role="alert"
              style={{
                margin: "10px 0 0",
                padding: "10px 12px",
                border: "1px solid var(--ac-danger)",
                borderRadius: "var(--ac-radius)",
                background: "var(--ac-danger-50)",
                color: "var(--ac-danger)",
                fontSize: "var(--ac-text-xs)",
                fontWeight: 600,
              }}
            >
              {media.recordingRooms} {media.recordingRooms === 1 ? "room is" : "rooms are"} RECORDING.
              Nothing in this product records a lesson and every token is issued with{" "}
              <code>recorder: false</code>, so this is not a setting somebody changed in the UI — check the
              LiveKit project for an egress or a room-composite job before the next class starts.
            </p>
          )}

          {media.unprobed > 0 && (
            /**
             * Said out loud rather than silently truncated.
             *
             * `settling` is only counted for rooms whose participant list was
             * actually read, and the probe is capped at the busiest few. A
             * reader who does not know that reads "settling: 0" as "nobody is
             * stuck", which is the opposite of what an unprobed room means.
             */
            <p style={{ margin: "8px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {media.unprobed} live {media.unprobed === 1 ? "room was" : "rooms were"} not probed (cap{" "}
              {media.probeCap}), so the settling count covers the busiest rooms only.
            </p>
          )}

          {media.rooms.length > 0 && (
            <Panel className="mt-2.5" padded={false}>
              <table className="ac-ledger" style={{ width: "100%" }}>
                <thead>
                  <tr>
                    <th>Room</th>
                    <th style={{ textAlign: "right" }}>In</th>
                    <th style={{ textAlign: "right" }}>Publishing</th>
                    <th style={{ textAlign: "right" }}>Settling</th>
                    <th>Opened</th>
                  </tr>
                </thead>
                <tbody>
                  {media.rooms.slice(0, ROOM_DISPLAY_CAP).map((room) => (
                    <tr key={room.roomId}>
                      <td style={{ fontFamily: "var(--ac-font-data)", fontSize: "var(--ac-text-xs)" }}>
                        {room.roomId}
                        {room.recording && (
                          <span style={{ color: "var(--ac-danger)", fontWeight: 700 }}> · RECORDING</span>
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>{room.participants}</td>
                      <td style={{ textAlign: "right" }}>{room.publishers}</td>
                      <td style={{ textAlign: "right" }}>
                        {/* Null is "not probed", which is not the same fact as
                            zero and must not render as one. */}
                        {room.settling === null ? "—" : room.settling}
                      </td>
                      <td>
                        <Timestamp value={room.openedAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
        </>
      ) : (
        <Panel>
          <Degraded reason={media.reason} />
        </Panel>
      )}

      <h2 className="ac-section" style={{ margin: "20px 0 10px" }}>
        CONNECTION QUALITY · LAST 7 DAYS
      </h2>

      {grades.ok ? (
        <>
          <MetricRail
            metrics={[
              { label: "Good", value: num(grades.good) },
              { label: "Fair", value: num(grades.fair) },
              { label: "Poor", value: num(grades.poor) },
              {
                /**
                 * Null is "nothing was reported", which is a different fact
                 * from 0% and must not render as one. A quiet week showing
                 * "0% poor" reads as a healthy platform; "—" reads as what it
                 * actually is, which is no data.
                 */
                label:
                  grades.poorPercent === null
                    ? "Poor share (nothing reported)"
                    : `Poor share of ${num(grades.reported)}`,
                value: grades.poorPercent === null ? "—" : `${grades.poorPercent}%`,
              },
              { label: "No report (old client or drop)", value: num(grades.unreported) },
            ]}
          />
          <p style={{ margin: "8px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Platform-wide only. This measures somebody&apos;s internet connection, not their teaching —
            there is no per-tutor figure here and there must not be one.
          </p>
        </>
      ) : (
        <Panel>
          <Degraded reason={grades.reason} />
        </Panel>
      )}

      <h2 className="ac-section" style={{ margin: "20px 0 10px" }}>
        NETWORK PATH AND LOSS · LAST 7 DAYS
      </h2>

      {network.ok ? (
        <>
          <MetricRail
            metrics={[
              {
                // "—", not 0%, when no browser has said: no data is not a healthy network.
                label:
                  network.relayedPercent === null
                    ? "Through a relay (nothing reported)"
                    : `Through a relay, of ${num(network.pathReported)}`,
                value: network.relayedPercent === null ? "—" : `${network.relayedPercent}%`,
              },
              {
                label:
                  network.averageLossPercent === null
                    ? "Packet loss (nothing reported)"
                    : `Average packet loss, of ${num(network.lossReported)}`,
                value: network.averageLossPercent === null ? "—" : `${network.averageLossPercent}%`,
              },
              { label: `Losing ${LOSSY_PERCENT}% or more`, value: num(network.lossy) },
            ]}
          />
          <p style={{ margin: "8px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            As each browser measured it when its connection grade changed. A high relay share means UDP is
            being blocked on the way to the media server; it is not anybody&apos;s fault, and it is platform-wide only.
          </p>
        </>
      ) : (
        <Panel>
          <Degraded reason={network.reason} />
        </Panel>
      )}

      <p style={{ margin: "12px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Read <Timestamp value={health.generatedAt} />.
      </p>
    </section>
  );
}
