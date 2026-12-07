"use client";

import { useMemo, useState, useTransition } from "react";

import {
  restoreTemplateVersionAction,
  saveTemplateAction,
  sendTestToSelfAction,
  setTemplateEnabledAction,
  type TemplateActionResult,
} from "../_lib/email-template-actions";
import {
  TEMPLATE_LIMITS,
  draftProblem,
  renderDraft,
  unknownPlaceholders,
  type Rendered,
  type TemplateVariable,
} from "../_lib/email-template-catalogue";

/**
 * Write the wording, see what it produces, send it to yourself, and go back.
 *
 * The preview is rendered by the same `renderDraft` the test email uses, which
 * is the point: a preview produced one way and a test produced another is a
 * preview that can be wrong about the only thing it exists to show. Both fill
 * `{{placeholders}}` from the declared examples, so the examples are not
 * decoration — they are what gets rendered and emailed.
 *
 * The HTML preview goes in a sandboxed iframe. Email bodies are full of table
 * layouts and inline styles, and dropping that into the page would let a
 * template's CSS reach the console's own markup; `sandbox=""` also means a
 * pasted `<script>` cannot run while somebody is editing it.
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

const AREA: React.CSSProperties = {
  ...FIELD,
  height: "260px",
  padding: "10px",
  fontFamily: "var(--ac-font-mono, ui-monospace, monospace)",
  fontSize: "var(--ac-text-xs)",
  lineHeight: 1.5,
  resize: "vertical",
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
  marginTop: "16px",
};

const PRE: React.CSSProperties = {
  margin: 0,
  maxHeight: "320px",
  overflow: "auto",
  fontFamily: "var(--ac-font-mono, ui-monospace, monospace)",
  fontSize: "var(--ac-text-xs)",
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  color: "var(--ac-ink)",
};

function Notice({ result }: { result: TemplateActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "8px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

export type VersionSummary = {
  id: string;
  version: number;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  savedAt: Date | string;
  savedBy: string;
};

type Field = "subject" | "bodyHtml" | "bodyText";

/** Zipped lines, flagged where they differ. Enough to read a change by eye. */
function lineRows(left: string, right: string): Array<{ left: string; right: string; changed: boolean }> {
  const a = left.split("\n");
  const b = right.split("\n");
  const rows: Array<{ left: string; right: string; changed: boolean }> = [];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const l = a[index] ?? "";
    const r = b[index] ?? "";
    rows.push({ left: l, right: r, changed: l !== r });
  }
  return rows;
}

export function TemplateEditor({
  templateKey,
  label,
  what,
  transactional,
  enabled,
  hasRow,
  initial,
  builtIn,
  versions,
}: {
  templateKey: string;
  label: string;
  what: string;
  transactional: boolean;
  enabled: boolean;
  hasRow: boolean;
  initial: { subject: string; bodyHtml: string; bodyText: string; variables: TemplateVariable[] };
  builtIn: Rendered | null;
  versions: VersionSummary[];
}) {
  const [subject, setSubject] = useState(initial.subject);
  const [bodyHtml, setBodyHtml] = useState(initial.bodyHtml);
  const [bodyText, setBodyText] = useState(initial.bodyText);
  const [variables, setVariables] = useState<TemplateVariable[]>(initial.variables);
  const [cursor, setCursor] = useState<{ field: Field; at: number }>({ field: "bodyHtml", at: 0 });
  const [reason, setReason] = useState("");
  const [compare, setCompare] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<TemplateActionResult | null>(null);
  const [liveResult, setLiveResult] = useState<TemplateActionResult | null>(null);
  const [testResult, setTestResult] = useState<TemplateActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const draft = useMemo(
    () => ({ key: templateKey, subject, bodyHtml, bodyText, variables }),
    [templateKey, subject, bodyHtml, bodyText, variables],
  );

  const rendered = useMemo(() => renderDraft(draft), [draft]);
  const problem = draftProblem(draft);
  const undeclared = useMemo(
    () => unknownPlaceholders(`${subject}\n${bodyHtml}\n${bodyText}`, variables),
    [subject, bodyHtml, bodyText, variables],
  );

  const setField = (field: Field, value: string) => {
    if (field === "subject") setSubject(value);
    else if (field === "bodyHtml") setBodyHtml(value);
    else setBodyText(value);
  };

  const valueOf = (field: Field) => (field === "subject" ? subject : field === "bodyHtml" ? bodyHtml : bodyText);

  /** Insert a placeholder where the caret last was, not at the end. */
  const insert = (name: string) => {
    const token = `{{${name}}}`;
    const current = valueOf(cursor.field);
    const at = Math.min(Math.max(cursor.at, 0), current.length);
    setField(cursor.field, `${current.slice(0, at)}${token}${current.slice(at)}`);
    setCursor({ field: cursor.field, at: at + token.length });
  };

  const track = (field: Field) => ({
    onFocus: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setCursor({ field, at: event.currentTarget.selectionStart ?? 0 }),
    onSelect: (event: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setCursor({ field, at: event.currentTarget.selectionStart ?? 0 }),
    onKeyUp: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setCursor({ field, at: event.currentTarget.selectionStart ?? 0 }),
  });

  const comparing = versions.find((version) => version.id === compare) ?? null;

  return (
    <section style={{ ...CARD, marginTop: "24px" }}>
      <header style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "baseline" }}>
        <h2 style={{ fontSize: "var(--ac-text-lg)", fontWeight: 700, color: "var(--ac-ink)" }}>{label}</h2>
        <code className="ac-data" style={{ color: "var(--ac-ink-3)" }}>
          {templateKey}
        </code>
        <span
          style={{
            marginLeft: "auto",
            fontSize: "var(--ac-text-xs)",
            fontWeight: 700,
            color: enabled ? "var(--ac-ok)" : "var(--ac-warn)",
          }}
        >
          {enabled ? "Customers get this row" : "Customers get the built-in"}
        </span>
      </header>
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
        {what}
        {transactional &&
          " This one is transactional: it is exempt from the volume ceiling and from the email kill switch, because somebody who cannot receive it cannot use the site."}
      </p>

      {/* ------------------------------------------------------------------ */}
      {/* Variables                                                          */}
      {/* ------------------------------------------------------------------ */}
      <div style={{ ...CARD, background: "var(--ac-surface-2)" }}>
        <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>Variables</h3>
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
          Click one to drop it where the caret is. The example beside it is what the preview and the test email
          render, so keep them obviously fake — they do get sent.
        </p>

        {variables.length === 0 && (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", marginTop: "8px" }}>
            This template declares no variables, so every word of it is fixed for every recipient.
          </p>
        )}

        <ul style={{ marginTop: "10px" }}>
          {variables.map((variable, index) => (
            <li
              key={variable.name}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(9rem, auto) 1fr minmax(8rem, 1.2fr) 2rem",
                gap: "8px",
                alignItems: "center",
                padding: "4px 0",
              }}
            >
              <button
                type="button"
                onClick={() => insert(variable.name)}
                style={{ ...GHOST, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)" }}
              >
                {`{{${variable.name}}}`}
              </button>
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>{variable.label}</span>
              <input
                aria-label={`Example value for ${variable.name}`}
                value={variable.example}
                onChange={(event) =>
                  setVariables((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, example: event.target.value } : entry,
                    ),
                  )
                }
                style={{ ...FIELD, height: "28px", fontSize: "var(--ac-text-xs)" }}
              />
              <button
                type="button"
                aria-label={`Remove ${variable.name}`}
                onClick={() => setVariables((current) => current.filter((_, position) => position !== index))}
                style={{ ...GHOST, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)" }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>

        {undeclared.length > 0 && (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", marginTop: "8px" }}>
            Used but not declared. The sender fills an unknown placeholder with nothing, so each of these
            deletes a word from the email rather than showing up in it — the preview does the same. Declare it,
            or take it out of the body:{" "}
            {undeclared.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() =>
                  setVariables((current) => [...current, { name, label: name, example: `[${name}]` }])
                }
                style={{ ...GHOST, height: "24px", padding: "0 6px", fontSize: "var(--ac-text-xs)", margin: "0 4px" }}
              >
                declare {name}
              </button>
            ))}
          </p>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* Edit                                                               */}
      {/* ------------------------------------------------------------------ */}
      <div style={{ marginTop: "16px" }}>
        <label style={LABEL} htmlFor="template-subject">
          Subject
        </label>
        <input
          id="template-subject"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          {...track("subject")}
          style={FIELD}
          maxLength={TEMPLATE_LIMITS.subjectMax}
        />
      </div>

      <div style={{ display: "grid", gap: "12px", marginTop: "12px", gridTemplateColumns: "1fr 1fr" }}>
        <div>
          <label style={LABEL} htmlFor="template-html">
            HTML body
          </label>
          <textarea
            id="template-html"
            value={bodyHtml}
            onChange={(event) => setBodyHtml(event.target.value)}
            {...track("bodyHtml")}
            style={AREA}
          />
        </div>
        <div>
          <label style={LABEL} htmlFor="template-text">
            Plain-text body
          </label>
          <textarea
            id="template-text"
            value={bodyText}
            onChange={(event) => setBodyText(event.target.value)}
            {...track("bodyText")}
            style={AREA}
          />
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
            Not optional. A mail with no text part is scored as spam by most filters, and this account has been
            in the SES sandbox once already.
          </p>
        </div>
      </div>

      {problem && (
        <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)", marginTop: "8px", fontWeight: 600 }}>
          {problem}
        </p>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
        <button
          type="button"
          disabled={pending || problem !== null}
          onClick={() =>
            startTransition(async () => {
              setSaveResult(await saveTemplateAction(draft));
            })
          }
          style={{ ...BUTTON, opacity: pending || problem ? 0.5 : 1 }}
        >
          {pending ? "Working…" : hasRow ? "Save a new version" : "Save as a draft row"}
        </button>

        <button
          type="button"
          disabled={pending || problem !== null}
          onClick={() =>
            startTransition(async () => {
              setTestResult(await sendTestToSelfAction(draft));
            })
          }
          style={{ ...GHOST, opacity: pending || problem ? 0.5 : 1 }}
          title="Sends this draft to your own account's address. There is no field for anybody else's."
        >
          Send a test to myself
        </button>
      </div>
      <Notice result={saveResult} />
      <Notice result={testResult} />

      {/* ------------------------------------------------------------------ */}
      {/* Live / built-in                                                    */}
      {/* ------------------------------------------------------------------ */}
      {hasRow && (
        <div style={{ ...CARD, borderColor: enabled ? "var(--ac-green-600)" : "var(--ac-line)" }}>
          <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
            {enabled ? "This row is what customers receive" : "This row is a draft"}
          </h3>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
            {enabled
              ? "Switching back to the built-in takes effect on the next email and keeps the row and its history."
              : "Nothing you have saved reaches anybody yet. Switching it on makes the next email of this kind use your wording."}
          </p>

          {!enabled ? (
            <form
              action={() => {
                startTransition(async () => {
                  const next = await setTemplateEnabledAction(templateKey, true, reason);
                  setLiveResult(next);
                  if (next.ok) setReason("");
                });
              }}
              style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginTop: "12px" }}
            >
              <div style={{ flex: "1 1 280px", minWidth: "200px" }}>
                <label style={LABEL} htmlFor="template-reason">
                  Why go live ({TEMPLATE_LIMITS.reasonMin} characters or more — it goes on the audit row)
                </label>
                <input
                  id="template-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  style={FIELD}
                  placeholder="Legal asked for the refund wording to change"
                />
              </div>
              <button
                type="submit"
                disabled={pending || reason.trim().length < TEMPLATE_LIMITS.reasonMin}
                style={{
                  ...BUTTON,
                  background: "var(--ac-green-600)",
                  opacity: pending || reason.trim().length < TEMPLATE_LIMITS.reasonMin ? 0.5 : 1,
                }}
              >
                Use this row for real emails
              </button>
            </form>
          ) : (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  setLiveResult(await setTemplateEnabledAction(templateKey, false));
                })
              }
              style={{ ...GHOST, marginTop: "12px", opacity: pending ? 0.5 : 1 }}
            >
              Go back to the built-in
            </button>
          )}
          <Notice result={liveResult} />
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* Preview                                                            */}
      {/* ------------------------------------------------------------------ */}
      <div style={{ display: "grid", gap: "12px", marginTop: "16px", gridTemplateColumns: "1fr 1fr" }}>
        <div style={CARD}>
          <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
            Your draft, with the examples filled in
          </h3>
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "6px" }}>
            <strong>Subject:</strong> {rendered.subject || <span style={{ color: "var(--ac-ink-3)" }}>empty</span>}
          </p>
          <iframe
            title="Draft preview"
            // Scripts, forms and navigation all blocked: an email body is
            // untrusted markup an operator pasted, and this page is the admin.
            sandbox=""
            srcDoc={rendered.html}
            style={{
              width: "100%",
              height: "280px",
              marginTop: "8px",
              border: "1px solid var(--ac-line)",
              borderRadius: "var(--ac-radius-sm)",
              background: "#ffffff",
            }}
          />
          <details style={{ marginTop: "8px" }}>
            <summary style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", cursor: "pointer" }}>
              Plain-text part
            </summary>
            <pre style={{ ...PRE, marginTop: "6px" }}>{rendered.text}</pre>
          </details>
        </div>

        <div style={CARD}>
          <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>
            What goes out today
          </h3>
          {builtIn ? (
            <>
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "6px" }}>
                <strong>Subject:</strong> {builtIn.subject}
              </p>
              <iframe
                title="Current email preview"
                sandbox=""
                srcDoc={builtIn.html}
                style={{
                  width: "100%",
                  height: "280px",
                  marginTop: "8px",
                  border: "1px solid var(--ac-line)",
                  borderRadius: "var(--ac-radius-sm)",
                  background: "#ffffff",
                }}
              />
            </>
          ) : (
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", marginTop: "6px" }}>
              The sender could not render this key, so there is nothing to compare against. A rule naming it would
              send nothing — check the key against the built-in list.
            </p>
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* History                                                            */}
      {/* ------------------------------------------------------------------ */}
      {versions.length > 0 && (
        <div style={CARD}>
          <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>History</h3>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
            Every save, newest first. Restoring one writes it back on top as a new version rather than deleting
            anything, so the log keeps saying what happened.
          </p>

          <ul style={{ marginTop: "10px", borderTop: "1px solid var(--ac-line)" }}>
            {versions.map((version) => (
              <li key={version.id} style={{ borderBottom: "1px solid var(--ac-line)", padding: "8px 0" }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "baseline" }}>
                  <span className="ac-num" style={{ fontWeight: 700, color: "var(--ac-ink)" }}>
                    v{version.version}
                  </span>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                    {version.subject}
                  </span>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    {new Date(version.savedAt).toISOString().slice(0, 16).replace("T", " ")} UTC · {version.savedBy}
                  </span>
                  <span style={{ marginLeft: "auto", display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      onClick={() => setCompare(compare === version.id ? null : version.id)}
                      style={{ ...GHOST, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)" }}
                    >
                      {compare === version.id ? "Hide" : "Compare"}
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        startTransition(async () => {
                          const next = await restoreTemplateVersionAction(version.id, reason);
                          setLiveResult(next);
                          if (next.ok) {
                            setSubject(version.subject);
                            setBodyHtml(version.bodyHtml);
                            setBodyText(version.bodyText);
                          }
                        })
                      }
                      style={{ ...GHOST, height: "28px", padding: "0 8px", fontSize: "var(--ac-text-xs)" }}
                      title={
                        enabled
                          ? "This template is live, so a restore needs the reason above and takes effect immediately."
                          : "Restores this version into the draft row."
                      }
                    >
                      Restore
                    </button>
                  </span>
                </div>
              </li>
            ))}
          </ul>

          {comparing && (
            <div style={{ marginTop: "12px", overflowX: "auto" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "8px",
                  fontSize: "var(--ac-text-xs)",
                  fontWeight: 700,
                  color: "var(--ac-ink-2)",
                }}
              >
                <span>v{comparing.version} HTML</span>
                <span>What is in the editor now</span>
              </div>
              <div style={{ marginTop: "4px" }}>
                {lineRows(comparing.bodyHtml, bodyHtml).map((row, index) => (
                  <div
                    key={index}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: "8px",
                      background: row.changed ? "var(--ac-warn-50)" : "transparent",
                    }}
                  >
                    <pre style={PRE}>{row.left}</pre>
                    <pre style={PRE}>{row.right}</pre>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
