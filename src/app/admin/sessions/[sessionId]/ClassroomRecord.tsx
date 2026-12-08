import type { ClassroomRecord } from "../../_lib/studio";
import type { WhisperLine } from "@/lib/studio/whisper";

/**
 * What the Studio recorded of this class, as dispute evidence: each seat's
 * join, leave, reconnects and connected time, then the room's event stream
 * as kind, actor and time. Server-rendered, no payloads.
 *
 * Whisper text sits behind a GET form rather than a link, so nothing prefetches
 * it: the read is logged when somebody presses the button, not when a cursor
 * passes over it.
 */

const LINE: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "4px 10px",
  padding: "4px 0",
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-2)",
  overflowWrap: "anywhere",
};

const MUTED: React.CSSProperties = { fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" };

function At({ value, zone, withDate = false }: { value: Date | null; zone: string; withDate?: boolean }) {
  if (!value) return <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    ...(withDate ? { day: "numeric", month: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(value);
  return <time dateTime={value.toISOString()}>{text}</time>;
}

export function ClassroomRecordPanel({
  record,
  zone,
  mayReadWhispers,
  whispers,
}: {
  record: ClassroomRecord;
  /** The zone the page's other times are read in (the tutor's). */
  zone: string;
  mayReadWhispers: boolean;
  /** Undefined: not asked for. Null: asked, but the read could not be logged. */
  whispers?: WhisperLine[] | null;
}) {
  if (record.state === "none") {
    return <p style={MUTED}>Nobody opened a Studio room for this class, so there is no classroom record.</p>;
  }
  if (record.state === "unavailable") {
    return <p style={MUTED}>The Studio tables are not on this database yet (migration phase11/001).</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <p style={MUTED}>
        Room {record.status}. Opened <At value={record.openedAt} zone={zone} withDate />, ended{" "}
        <At value={record.endedAt} zone={zone} withDate />. Times in {zone}.
      </p>

      <div>
        <h3 style={{ margin: 0, fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink)" }}>Seats</h3>
        {record.seats.length === 0 ? (
          <p style={MUTED}>Nobody took a seat.</p>
        ) : (
          <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {record.seats.map((seat) => (
              <li key={seat.userId} style={LINE}>
                <span style={{ fontWeight: 600, color: "var(--ac-ink)" }}>
                  {seat.name} ({seat.role})
                </span>
                <span>
                  Joined <At value={seat.joinedAt} zone={zone} withDate />
                </span>
                <span>
                  Left <At value={seat.leftAt} zone={zone} withDate />
                </span>
                <span>{seat.rejoinCount === 1 ? "1 reconnect" : `${seat.rejoinCount} reconnects`}</span>
                <span>
                  {seat.connectedMinutes === null
                    ? "Connected time not measured"
                    : `Connected ${seat.connectedMinutes} min (media server)`}
                </span>
              </li>
            ))}
          </ul>
        )}
        {record.observerCount > 0 && (
          <p style={MUTED}>
            {record.observerCount} invisible observer(s) from the team. Who they were is in the access log.
          </p>
        )}
      </div>

      <div>
        <h3 style={{ margin: 0, fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink)" }}>
          What happened in the room
        </h3>
        {record.eventTotal > record.events.length && (
          <p style={MUTED}>
            Showing the first {record.events.length} of {record.eventTotal} events.
          </p>
        )}
        {record.events.length === 0 ? (
          <p style={MUTED}>Nothing was recorded in this room.</p>
        ) : (
          <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {record.events.map((event) => (
              <li key={event.id} style={LINE}>
                <At value={event.at} zone={zone} />
                <code style={{ color: "var(--ac-ink)" }}>{event.kind}</code>
                <span>{event.actor}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {record.whisperCount > 0 && (
        <div>
          <h3 style={{ margin: 0, fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink)" }}>
            Whispers between the tutor and the team ({record.whisperCount})
          </h3>
          {whispers ? (
            <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {whispers.map((line) => (
                <li key={line.id} style={LINE}>
                  <At value={line.at} zone={zone} />
                  <span style={{ fontWeight: 600 }}>{line.from === "staff" ? "Team" : line.from === "tutor" ? "Tutor" : "Unknown"}</span>
                  <span style={{ color: "var(--ac-ink)" }}>{line.body}</span>
                </li>
              ))}
            </ul>
          ) : whispers === null ? (
            <p role="status" style={{ ...MUTED, color: "var(--ac-danger)" }}>
              This read could not be written to the access log, so the whispers are not shown. Try again.
            </p>
          ) : mayReadWhispers ? (
            <form method="get" style={{ marginTop: "6px" }}>
              <input type="hidden" name="whispers" value="1" />
              <button
                type="submit"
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
                Read the whispers (this read is logged)
              </button>
            </form>
          ) : (
            <p style={MUTED}>Reading them needs the Studio watch permission.</p>
          )}
        </div>
      )}
    </div>
  );
}
