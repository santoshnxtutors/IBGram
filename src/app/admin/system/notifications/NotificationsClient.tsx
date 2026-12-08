"use client";

import { Fragment, useMemo, useState, useTransition } from "react";

import {
  AUDIENCE_LABELS,
  CHANNELS,
  CHANNEL_LABELS,
  GLOBAL_HOURLY,
  GLOBAL_HOURLY_RANGE,
  TRANSACTIONAL_HEADROOM_HOURLY,
  eventDefinition,
  type Channel,
} from "@/lib/notifications/types";

import {
  deleteNotificationRuleAction,
  saveNotificationRuleAction,
  setEmailKillSwitchAction,
  type NotificationRuleResult,
} from "../../_lib/notification-rule-actions";
import {
  GRID_AUDIENCES,
  cellFor,
  cellWarning,
  describeCell,
  matrixGroups,
  parseChannels,
  ruleIndex,
  type GridAudience,
  type MatrixRule,
} from "../../_lib/notification-matrix";
import { BUILT_IN_TEMPLATES } from "../../_lib/email-template-catalogue";
import { setEmailHourlyCapAction } from "./cap-actions";

/**
 * The coverage matrix, and the one switch that stops email.
 *
 * Events down, audiences across, one cell per rule. Clicking a cell opens a
 * single editor below the grid rather than drawing a form in every cell: there
 * are over fifty events and four columns, and two hundred inline forms is a
 * page nobody can read and a DOM nobody should ship.
 */

const FIELD: React.CSSProperties = {
  height: "36px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "0 10px",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const BUTTON: React.CSSProperties = {
  height: "36px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
};

const GHOST: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  border: "1px solid var(--ac-line-strong)",
};

const CARD: React.CSSProperties = {
  border: "1px solid var(--ac-line)",
  borderRadius: "var(--ac-radius)",
  background: "var(--ac-surface)",
  padding: "16px",
  marginBottom: "24px",
};

function Notice({ result }: { result: NotificationRuleResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

/* -------------------------------------------------------------------------- */
/* Kill switch                                                                */
/* -------------------------------------------------------------------------- */

/** `requireConfirmed` refuses anything shorter. */
const REASON_MIN = 8;

/**
 * The switch, and — just as importantly — what it does not do.
 *
 * Both halves are on the panel on purpose. A kill switch whose scope is unclear
 * is a switch nobody throws: the operator at 2am has to be certain that
 * stopping the flood will not also stop the password reset the customer on the
 * phone is waiting for. So the panel says which mail keeps flowing, by name.
 */
export function EmailKillSwitchPanel({
  on,
  reason,
  since,
}: {
  on: boolean;
  reason: string | null;
  since: string | null;
}) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<NotificationRuleResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div style={{ ...CARD, borderColor: on ? "var(--ac-danger)" : "var(--ac-line)" }}>
      <p
        style={{
          fontSize: "var(--ac-text-base)",
          fontWeight: 700,
          color: on ? "var(--ac-danger)" : "var(--ac-ink)",
        }}
      >
        {on ? "Non-transactional email is halted" : "Email is flowing"}
      </p>
      <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "2px" }}>
        {on
          ? `Every non-transactional send is being recorded with status "suppressed" and reaching nobody${
              since ? `, since ${since}` : ""
            }.${reason ? ` Reason given: "${reason}".` : ""}`
          : "One switch stops every notification email at once, without touching a single rule — so turning it off puts them all back exactly as they were."}
      </p>

      <div
        style={{
          marginTop: "10px",
          padding: "10px 12px",
          borderRadius: "var(--ac-radius-sm)",
          background: "var(--ac-surface-2)",
          fontSize: "var(--ac-text-xs)",
          color: "var(--ac-ink-2)",
        }}
      >
        <p style={{ fontWeight: 700, color: "var(--ac-ink)" }}>What it stops</p>
        <p>
          Reminders, nudges, digests, review requests, broadcasts, package and class notices — anything a rule
          sends because something happened.
        </p>
        <p style={{ fontWeight: 700, color: "var(--ac-ink)", marginTop: "6px" }}>What it does NOT stop</p>
        <p>
          Transactional mail: payment receipts and refunds, payout notices, login credentials, email
          verification, password resets, demo confirmations and new-device alerts. Those are marked
          transactional in the event catalogue and are exempt by design — a switch that also stopped a password
          reset is one nobody would dare use, which makes it useless at the moment it is needed. In-app
          notifications are unaffected either way.
        </p>
      </div>

      <form
        action={() => {
          startTransition(async () => {
            const next = await setEmailKillSwitchAction(!on, text);
            setResult(next);
            if (next.ok) setText("");
          });
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "12px" }}
      >
        <div style={{ flex: "1 1 280px", minWidth: "200px" }}>
          <label style={LABEL} htmlFor="email-kill-reason">
            Why ({REASON_MIN} characters or more — it goes on the audit row)
          </label>
          <input
            id="email-kill-reason"
            value={text}
            onChange={(event) => setText(event.target.value)}
            style={FIELD}
            placeholder={on ? "The loop is fixed and the queue is drained" : "A rule is mailing the same people repeatedly"}
          />
        </div>
        <button
          type="submit"
          disabled={pending || text.trim().length < REASON_MIN}
          style={{
            ...BUTTON,
            background: on ? "var(--ac-green-600)" : "var(--ac-danger)",
            opacity: pending || text.trim().length < REASON_MIN ? 0.5 : 1,
          }}
        >
          {pending ? "Working…" : on ? "Resume email" : "Halt non-transactional email"}
        </button>
      </form>
      <Notice result={result} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* The platform's hourly cap                                                  */
/* -------------------------------------------------------------------------- */

const formatCount = (n: number) => n.toLocaleString("en-IN");

/**
 * The one ceiling an operator may move, inside a fixed range, with a reason.
 *
 * Says what happens past it, because "cap" reads like "drop": mail past it is
 * queued and sent oldest first as the hour frees up, and only mail held for
 * over a day is closed unsent.
 */
export function EmailHourlyCapPanel({
  perHour,
  reason,
  since,
}: {
  perHour: number;
  reason: string | null;
  since: string | null;
}) {
  const [value, setValue] = useState(String(perHour));
  const [text, setText] = useState("");
  const [result, setResult] = useState<NotificationRuleResult | null>(null);
  const [pending, startTransition] = useTransition();

  const next = Number(value);
  const inRange = Number.isInteger(next) && next >= GLOBAL_HOURLY_RANGE.min && next <= GLOBAL_HOURLY_RANGE.max;
  const ready = inRange && next !== perHour && text.trim().length >= REASON_MIN;

  return (
    <div style={CARD}>
      <p style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
        Platform cap: {formatCount(perHour)} emails an hour
      </p>
      <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "2px" }}>
        {reason
          ? `Set${since ? ` ${since}` : ""}. Reason given: "${reason}".`
          : `The default, ${formatCount(GLOBAL_HOURLY)}.`}{" "}
        Mail past the cap is queued, not dropped, and sent oldest first as the hour frees up; anything held for
        over a day is closed instead of sent late. Transactional mail has {formatCount(TRANSACTIONAL_HEADROOM_HOURLY)}{" "}
        more on top, so a busy hour never holds a receipt or a password reset.
      </p>

      <form
        action={() => {
          startTransition(async () => {
            const saved = await setEmailHourlyCapAction(next, text);
            setResult(saved);
            if (saved.ok) setText("");
          });
        }}
        style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "12px" }}
      >
        <div style={{ flex: "0 1 180px", minWidth: "140px" }}>
          <label style={LABEL} htmlFor="email-hourly-cap">
            Emails an hour ({formatCount(GLOBAL_HOURLY_RANGE.min)}–{formatCount(GLOBAL_HOURLY_RANGE.max)})
          </label>
          <input
            id="email-hourly-cap"
            type="number"
            inputMode="numeric"
            min={GLOBAL_HOURLY_RANGE.min}
            max={GLOBAL_HOURLY_RANGE.max}
            step={1}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            style={FIELD}
          />
        </div>
        <div style={{ flex: "1 1 280px", minWidth: "200px" }}>
          <label style={LABEL} htmlFor="email-cap-reason">
            Why ({REASON_MIN} characters or more — it goes on the audit row)
          </label>
          <input
            id="email-cap-reason"
            value={text}
            onChange={(event) => setText(event.target.value)}
            style={FIELD}
            placeholder="Term-start reminders need more room this week"
          />
        </div>
        <button
          type="submit"
          disabled={pending || !ready}
          style={{ ...BUTTON, opacity: pending || !ready ? 0.5 : 1 }}
        >
          {pending ? "Working…" : "Set the cap"}
        </button>
      </form>
      {!inRange && value.trim() !== "" && (
        <p style={{ marginTop: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          A whole number from {formatCount(GLOBAL_HOURLY_RANGE.min)} to {formatCount(GLOBAL_HOURLY_RANGE.max)}.
        </p>
      )}
      <Notice result={result} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* The grid                                                                   */
/* -------------------------------------------------------------------------- */

type Draft = {
  eventType: string;
  audience: GridAudience;
  channels: Channel[];
  templateKey: string;
  throttleMinutes: string;
  dryRun: boolean;
  enabled: boolean;
};

/**
 * A new cell starts in dry run, enabled, with no channels off.
 *
 * Same policy as a new automation rule: nothing an operator has not read back
 * goes live in the click that creates it. Enabled matters too — a disabled
 * dry-run rule writes no outbound row at all, so there would be nothing to
 * review before taking it live.
 */
function draftFor(eventType: string, audience: GridAudience, rule: MatrixRule | null): Draft {
  if (!rule) {
    const event = eventDefinition(eventType);
    return {
      eventType,
      audience,
      // Staff default to the digest, per §5.3: the plan's own guard says staff
      // events are digested unless they are urgent.
      channels: audience === "staff" && !event?.urgent ? ["digest"] : ["inapp"],
      templateKey: "",
      throttleMinutes: "0",
      dryRun: true,
      enabled: true,
    };
  }
  return {
    eventType,
    audience,
    channels: parseChannels(rule.channels),
    templateKey: rule.templateKey ?? "",
    throttleMinutes: String(rule.throttleMinutes),
    dryRun: rule.dryRun,
    enabled: rule.enabled,
  };
}

/** Five columns, all sized. A partial width budget is what makes a grid wrap. */
const EVENT_WIDTH = "22rem";
const AUDIENCE_WIDTH = "11rem";

export function NotificationMatrix({
  rules,
  templateKeys,
}: {
  rules: MatrixRule[];
  templateKeys: string[];
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<NotificationRuleResult | null>(null);
  const [pending, startTransition] = useTransition();

  const index = useMemo(() => ruleIndex(rules), [rules]);
  const groups = useMemo(() => matrixGroups(), []);

  const keys = useMemo(() => {
    const all = new Set<string>([...templateKeys, ...BUILT_IN_TEMPLATES.map((template) => template.key)]);
    return [...all].sort();
  }, [templateKeys]);

  const open = (eventType: string, audience: GridAudience, rule: MatrixRule | null) => {
    setResult(null);
    setDraft((current) =>
      current && current.eventType === eventType && current.audience === audience
        ? null
        : draftFor(eventType, audience, rule),
    );
  };

  const patch = (changes: Partial<Draft>) =>
    setDraft((current) => (current ? { ...current, ...changes } : current));

  const toggleChannel = (channel: Channel) =>
    setDraft((current) =>
      current
        ? {
            ...current,
            channels: current.channels.includes(channel)
              ? current.channels.filter((entry) => entry !== channel)
              : [...current.channels, channel],
          }
        : current,
    );

  const editingEvent = draft ? eventDefinition(draft.eventType) : null;

  return (
    <>
      <div className="ac-scroll" style={{ overflowX: "auto", marginBottom: "16px" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: "66rem" }}>
          <caption className="sr-only">
            Coverage matrix: every event the platform can notify about, and the channels each audience is told
            on. A dash means the event has no such audience.
          </caption>
          <colgroup>
            <col style={{ width: EVENT_WIDTH }} />
            {GRID_AUDIENCES.map((audience) => (
              <col key={audience} style={{ width: AUDIENCE_WIDTH }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                scope="col"
                style={{
                  textAlign: "left",
                  padding: "8px",
                  borderBottom: "1px solid var(--ac-line-strong)",
                  fontSize: "var(--ac-text-xs)",
                  color: "var(--ac-ink-2)",
                }}
              >
                Event
              </th>
              {GRID_AUDIENCES.map((audience) => (
                <th
                  key={audience}
                  scope="col"
                  style={{
                    textAlign: "left",
                    padding: "8px",
                    borderBottom: "1px solid var(--ac-line-strong)",
                    fontSize: "var(--ac-text-xs)",
                    color: "var(--ac-ink-2)",
                  }}
                >
                  {AUDIENCE_LABELS[audience]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group.group}>
                <tr>
                  <th
                    scope="colgroup"
                    colSpan={GRID_AUDIENCES.length + 1}
                    style={{
                      textAlign: "left",
                      padding: "10px 8px 4px",
                      fontSize: "var(--ac-text-xs)",
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: "var(--ac-ink-3)",
                      background: "var(--ac-surface-2)",
                    }}
                  >
                    {group.group}
                  </th>
                </tr>
                {group.events.map((event) => (
                  <tr key={event.type}>
                    <th
                      scope="row"
                      style={{
                        textAlign: "left",
                        padding: "6px 8px",
                        borderBottom: "1px solid var(--ac-line)",
                        fontSize: "var(--ac-text-sm)",
                        fontWeight: 500,
                        color: "var(--ac-ink)",
                      }}
                    >
                      {event.label}
                      {event.transactional && (
                        <span
                          title="Transactional: exempt from the volume ceiling and the kill switch."
                          style={{ marginLeft: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-azure-600)" }}
                        >
                          transactional
                        </span>
                      )}
                      {event.urgent && (
                        <span
                          title="Urgent: breaks a digest."
                          style={{ marginLeft: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}
                        >
                          urgent
                        </span>
                      )}
                      <br />
                      <code className="ac-data" style={{ color: "var(--ac-ink-3)" }}>
                        {event.type}
                      </code>
                    </th>

                    {GRID_AUDIENCES.map((audience) => {
                      const cell = cellFor(event, audience, index);
                      const selected =
                        draft?.eventType === event.type && draft?.audience === audience;

                      // Not applicable and no rule: a dash, and nothing to
                      // click. An editable cell here would invite configuring
                      // a notification nothing could deliver.
                      if (!cell.applicable && !cell.rule) {
                        return (
                          <td
                            key={audience}
                            style={{
                              padding: "6px 8px",
                              borderBottom: "1px solid var(--ac-line)",
                              color: "var(--ac-ink-3)",
                              fontSize: "var(--ac-text-sm)",
                            }}
                          >
                            —
                          </td>
                        );
                      }

                      const label = describeCell(cell, event.wired);
                      const warning = cellWarning(event, cell);
                      /**
                       * An unwired rule is drawn as a WARNING, not as live.
                       *
                       * It is the state most likely to be misread: the rule is
                       * saved, enabled and perfectly valid, and it will fire
                       * for nobody because nothing in the application raises
                       * its event. Colouring it green beside the rules that do
                       * work is how an operator ends up trusting a
                       * notification that never arrives.
                       */
                      const tone = !cell.rule
                        ? "var(--ac-ink-3)"
                        : !cell.applicable
                          ? "var(--ac-danger)"
                          : !cell.rule.enabled
                            ? "var(--ac-ink-3)"
                            : warning
                              ? "var(--ac-warn)"
                              : cell.rule.dryRun
                                ? "var(--ac-azure-600)"
                                : "var(--ac-ok)";

                      return (
                        <td
                          key={audience}
                          style={{ padding: "4px 6px", borderBottom: "1px solid var(--ac-line)" }}
                        >
                          <button
                            type="button"
                            onClick={() => open(event.type, audience, cell.rule)}
                            aria-pressed={selected}
                            style={{
                              width: "100%",
                              textAlign: "left",
                              padding: "4px 6px",
                              borderRadius: "var(--ac-radius-sm)",
                              border: `1px solid ${selected ? "var(--ac-navy-500)" : "transparent"}`,
                              background: selected ? "var(--ac-navy-50)" : "transparent",
                              color: tone,
                              fontSize: "var(--ac-text-xs)",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                            // The warning first: a rule that cannot fire is the state most likely to be
                            // misread, and the reason does not fit in a grid cell.
                            title={
                              warning ??
                              (cell.applicable
                                ? "Click to edit this cell"
                                : `"${event.label}" has no ${audience} audience, so this rule can never be delivered. Remove it.`)
                            }
                          >
                            {!cell.applicable && cell.rule ? `${label} — undeliverable` : label}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {draft && editingEvent && (
        <div style={CARD}>
          <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
            {editingEvent.label} → {AUDIENCE_LABELS[draft.audience]}
          </h3>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
            <code className="ac-data">{draft.eventType}</code> · this rule covers the whole audience. A rule for
            one staff level or one person carries a reference and is not a grid cell.
          </p>
          {editingEvent.directSend && (
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)", marginTop: "6px" }}>
              {editingEvent.directSend}
            </p>
          )}

          <fieldset style={{ marginTop: "12px", border: "none", padding: 0 }}>
            <legend style={LABEL}>Channels</legend>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
              {CHANNELS.map((channel) => (
                <label
                  key={channel}
                  style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                >
                  <input
                    type="checkbox"
                    checked={draft.channels.includes(channel)}
                    onChange={() => toggleChannel(channel)}
                  />
                  {CHANNEL_LABELS[channel]}
                </label>
              ))}
            </div>
            {draft.channels.length === 0 && (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)", marginTop: "6px" }}>
                No channels: the rule matches and does nothing. That is how the matrix shows a deliberate blank —
                use Remove if the cell should read &quot;not set&quot; instead.
              </p>
            )}
            {draft.channels.includes("digest") && draft.audience === "staff" && !editingEvent.urgent && (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "6px" }}>
                Digest for staff: each person gets the notice in their inbox, and on Monday one email listing
                last week&apos;s notices they have not read.
              </p>
            )}
            {draft.channels.includes("digest") && editingEvent.urgent && (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "6px" }}>
                This event is urgent, so a digest is promoted to email and in-app at send time — the contract
                does that, not this form.
              </p>
            )}
          </fieldset>

          <div
            style={{
              display: "grid",
              gap: "12px",
              marginTop: "12px",
              gridTemplateColumns: "minmax(14rem, 1fr) minmax(10rem, 1fr)",
            }}
          >
            <div>
              <label style={LABEL} htmlFor="rule-template">
                Email template (empty = the built-in for this event)
              </label>
              <select
                id="rule-template"
                value={draft.templateKey}
                onChange={(event) => patch({ templateKey: event.target.value })}
                style={FIELD}
              >
                <option value="">Use the built-in</option>
                {keys.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={LABEL} htmlFor="rule-throttle">
                Throttle (minutes between two sends to one person; 0 = none)
              </label>
              <input
                id="rule-throttle"
                type="number"
                min={0}
                max={10080}
                step={1}
                value={draft.throttleMinutes}
                onChange={(event) => patch({ throttleMinutes: event.target.value })}
                style={FIELD}
              />
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", marginTop: "12px" }}>
            <label style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
              <input type="checkbox" checked={draft.enabled} onChange={(event) => patch({ enabled: event.target.checked })} />
              Enabled
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
              <input type="checkbox" checked={draft.dryRun} onChange={(event) => patch({ dryRun: event.target.checked })} />
              Dry run — log what it would send, send nothing
            </label>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const next = await saveNotificationRuleAction({
                    eventType: draft.eventType,
                    audience: draft.audience,
                    channels: draft.channels,
                    templateKey: draft.templateKey,
                    throttleMinutes: Number(draft.throttleMinutes),
                    dryRun: draft.dryRun,
                    enabled: draft.enabled,
                  });
                  setResult(next);
                })
              }
              style={{ ...BUTTON, opacity: pending ? 0.5 : 1 }}
            >
              {pending ? "Working…" : "Save this cell"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const next = await deleteNotificationRuleAction(draft.eventType, draft.audience);
                  setResult(next);
                  if (next.ok) setDraft(null);
                })
              }
              style={{ ...GHOST, opacity: pending ? 0.5 : 1 }}
            >
              Remove the rule
            </button>
            <button type="button" onClick={() => setDraft(null)} style={GHOST}>
              Close
            </button>
          </div>

          <Notice result={result} />
        </div>
      )}

      {!draft && <Notice result={result} />}
    </>
  );
}
