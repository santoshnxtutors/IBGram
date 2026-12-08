"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  createMacroAction,
  deleteMacroAction,
  runMacroAction,
  setMacroEnabledAction,
  type MacroActionResult,
} from "../_lib/macro-actions";
import { WORK_TYPES } from "@/lib/work/queue";

import { MAX_JOB_DUE_MINUTES, MAX_JOB_TITLE_LENGTH, MAX_MACRO_ACTIONS, MAX_NOTE_LENGTH } from "../_lib/macro-schema";

/**
 * Composing a macro, and the two things you do to one afterwards.
 *
 * The draft is held in React state and serialised into the form as JSON on
 * submit, because `Macro.actions` is a Json column with a real validator
 * behind it — `parseMacroActions` — and that validator is the only thing
 * deciding what a macro may do. So this form does not try to be a second
 * authority on it: it offers the surface's own writable fields with their own
 * enum options, and lets the server refuse anything else with the sentence it
 * was going to refuse it with anyway.
 *
 * There is no edit: the engine exposes create, enable/disable and delete, and
 * nothing that rewrites an existing macro's actions. Repairing one therefore
 * means composing its replacement and deleting the original, which is what the
 * banner above says rather than this form pretending otherwise.
 */

export type SurfaceOption = {
  key: string;
  label: string;
  /** Prisma model name, carried into the bulk target a test run needs. */
  entityType: string;
  /** The column `addNote` appends to, or null when the surface has none. */
  noteField: string | null;
  /** The record has its own email address, so a macro may email it. */
  canEmail: boolean;
  /** The record has a demand-desk lead, so "assign to me" means something. */
  canAssign: boolean;
  /** Place kinds a macro on this surface may be limited to; empty for none. */
  scopeKinds: string[];
  fields: Array<{
    key: string;
    label: string;
    type: string;
    options?: Array<{ value: string; label: string }>;
  }>;
};

export type MacroOption = {
  id: string;
  name: string;
  surface: string;
  surfaceLabel: string;
  entityType: string;
  enabled: boolean;
};

/** A draft row. Mirrors `MacroAction`, with the blanks a half-built row has. */
type Draft =
  | { type: "setField"; field: string; value: string }
  | { type: "addNote"; text: string }
  | { type: "email"; templateKey: string }
  | { type: "createJob"; jobType: string; title: string; dueInMinutes: string }
  | { type: "assignToMe" };

/** Blank where the server would refuse it. Whether a value is allowed is the server's call. */
function isIncomplete(draft: Draft): boolean {
  switch (draft.type) {
    case "setField":
      return !draft.field || !draft.value.trim();
    case "addNote":
      return !draft.text.trim();
    case "email":
      return !draft.templateKey;
    case "createJob":
      return !draft.title.trim();
    case "assignToMe":
      return false;
  }
}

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
  height: "32px",
  padding: "0 12px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  cursor: "pointer",
};

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginTop: "16px",
      }}
    >
      <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>{title}</h3>
      {hint && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>{hint}</p>
      )}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: MacroActionResult | null }) {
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
      {/* The operation id is the only handle on the undo: `undoBulkAction`
          lives in the bulk bar, which keeps the id of the run it just made and
          nothing else. A test run performed from this page is recoverable for
          seven days, but only by someone holding this reference. */}
      {result.ok && result.operationId && (
        <span style={{ display: "block", fontWeight: 400, color: "var(--ac-ink-3)" }}>
          Operation {result.operationId}
          {result.undoableUntil
            ? ` — undoable until ${new Date(result.undoableUntil).toLocaleString("en-GB")}`
            : ""}
        </span>
      )}
    </p>
  );
}

export function MacrosClient({
  surfaces,
  macros,
  templates,
  canManage,
}: {
  surfaces: SurfaceOption[];
  macros: MacroOption[];
  /** Bodies an email action may send: coded ones and enabled template rows. */
  templates: Array<{ key: string; label: string }>;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [saveResult, setSaveResult] = useState<MacroActionResult | null>(null);
  const [testResult, setTestResult] = useState<MacroActionResult | null>(null);
  const [manageResult, setManageResult] = useState<MacroActionResult | null>(null);

  const [surfaceKey, setSurfaceKey] = useState(surfaces[0]?.key ?? "");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [scopeKind, setScopeKind] = useState("");
  const [testMacroId, setTestMacroId] = useState(macros[0]?.id ?? "");
  // Bumped after a save to remount the composer, which is how the uncontrolled
  // name and reason inputs are cleared. A saved macro left sitting in the form
  // reads as unsaved, and pressing Save again only earns "a macro called that
  // already exists".
  const [composerKey, setComposerKey] = useState(0);

  const surface = surfaces.find((entry) => entry.key === surfaceKey) ?? surfaces[0];
  const testMacro = macros.find((entry) => entry.id === testMacroId);

  // The server actions revalidate `/admin/<surface>` — the page the macro menu
  // lives on — so nothing invalidates this one. Without the refresh the table
  // above still shows the state from before the save.
  function settle(setter: (result: MacroActionResult) => void) {
    return (result: MacroActionResult) => {
      setter(result);
      if (result.ok) router.refresh();
    };
  }

  function updateDraft(index: number, next: Draft) {
    setDrafts((current) => current.map((draft, position) => (position === index ? next : draft)));
  }

  /**
   * A draft is complete when the server would accept it.
   *
   * Only the blanks are checked here. Whether a value is a permitted enum
   * member is the validator's call, and duplicating that list in the browser
   * is how the two of them start disagreeing.
   */
  const incomplete = drafts.some(isIncomplete);
  const full = drafts.length >= MAX_MACRO_ACTIONS;

  if (!surface) {
    return (
      <Card title="No surface accepts macros">
        <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          A macro can only set a field a surface publishes as both filterable and macro-writable. No
          surface currently does, so there is nothing to compose.
        </p>
      </Card>
    );
  }

  return (
    <>
      <Card
        title="Compose a macro"
        hint={`Up to ${MAX_MACRO_ACTIONS} actions, applied to every selected row in one transaction. Only the fields below may be set — a macro moves a lead's status, it does not rewrite the email address it arrived with. Undo puts fields and notes back; a job raised, a lead taken and an email sent stay done.`}
      >
        {!canManage && (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", marginBottom: "10px", fontWeight: 600 }}>
            You can read this page with automation.manage, but saving, running and deleting a macro
            need macros.manage. Ask an owner under Access.
          </p>
        )}

        <form
          key={composerKey}
          action={(formData) => {
            // The draft lives in state, not in named inputs: the action count
            // varies and each row's value control changes shape with the field
            // it names, so one JSON field is what the server already parses.
            formData.set("actions", JSON.stringify(drafts));
            startTransition(async () => {
              const result = await createMacroAction(formData);
              settle(setSaveResult)(result);
              if (result.ok) {
                setDrafts([]);
                setScopeKind("");
                setComposerKey((current) => current + 1);
              }
            });
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
            <div>
              <label style={LABEL} htmlFor="macro-surface">Surface</label>
              <select
                id="macro-surface"
                name="surface"
                style={FIELD}
                value={surfaceKey}
                onChange={(event) => {
                  setSurfaceKey(event.target.value);
                  // A half-built draft cannot survive the move: `status` on
                  // leads and `status` on tutors accept different values, and
                  // carrying the rows across would produce a macro that looks
                  // right and is refused on save.
                  setDrafts([]);
                  setScopeKind("");
                }}
              >
                {surfaces.map((entry) => (
                  <option key={entry.key} value={entry.key}>{entry.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={LABEL} htmlFor="macro-name">Name</label>
              <input
                id="macro-name"
                name="name"
                required
                minLength={2}
                maxLength={60}
                style={FIELD}
                placeholder="Contacted and noted"
              />
            </div>
            {surface.scopeKinds.length > 0 && (
              <>
                <div>
                  <label style={LABEL} htmlFor="macro-scope-kind">Limit to</label>
                  <select
                    id="macro-scope-kind"
                    name="scopeKind"
                    style={FIELD}
                    value={scopeKind}
                    onChange={(event) => setScopeKind(event.target.value)}
                  >
                    <option value="">Everywhere</option>
                    {surface.scopeKinds.map((kind) => (
                      <option key={kind} value={kind}>{`One ${kind}`}</option>
                    ))}
                  </select>
                </div>
                {scopeKind && (
                  <div>
                    <label style={LABEL} htmlFor="macro-scope-ref">{`Which ${scopeKind} (its slug)`}</label>
                    <input
                      id="macro-scope-ref"
                      name="scopeRef"
                      required
                      maxLength={80}
                      style={FIELD}
                      placeholder="gurgaon"
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <p style={{ ...LABEL, marginTop: "14px", marginBottom: "6px" }}>Actions</p>
          {drafts.length === 0 && (
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-3)" }}>
              Nothing yet. A macro needs at least one action.
            </p>
          )}

          {drafts.map((draft, index) => (
            <div
              key={index}
              style={{
                display: "grid",
                gap: "8px",
                gridTemplateColumns: "minmax(140px, 1fr) minmax(140px, 1.4fr) auto",
                alignItems: "end",
                marginBottom: "8px",
              }}
            >
              {draft.type === "email" ? (
                <div style={{ gridColumn: "1 / 3" }}>
                  <label style={LABEL} htmlFor={`draft-email-${index}`}>Email the record&apos;s own address</label>
                  <select
                    id={`draft-email-${index}`}
                    style={FIELD}
                    value={draft.templateKey}
                    onChange={(event) => updateDraft(index, { type: "email", templateKey: event.target.value })}
                  >
                    <option value="">Choose a message…</option>
                    {templates.map((template) => (
                      <option key={template.key} value={template.key}>{template.label}</option>
                    ))}
                  </select>
                </div>
              ) : draft.type === "createJob" ? (
                <div
                  style={{
                    gridColumn: "1 / 3",
                    display: "grid",
                    gap: "8px",
                    gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                  }}
                >
                  <div>
                    <label style={LABEL} htmlFor={`draft-job-type-${index}`}>Raise a job</label>
                    <select
                      id={`draft-job-type-${index}`}
                      style={FIELD}
                      value={draft.jobType}
                      onChange={(event) => updateDraft(index, { ...draft, jobType: event.target.value })}
                    >
                      {WORK_TYPES.map((entry) => (
                        <option key={entry.value} value={entry.value}>{entry.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={LABEL} htmlFor={`draft-job-title-${index}`}>Title</label>
                    <input
                      id={`draft-job-title-${index}`}
                      style={FIELD}
                      value={draft.title}
                      maxLength={MAX_JOB_TITLE_LENGTH}
                      onChange={(event) => updateDraft(index, { ...draft, title: event.target.value })}
                      placeholder="Call back about timings"
                    />
                  </div>
                  <div>
                    <label style={LABEL} htmlFor={`draft-job-due-${index}`}>Due in (minutes, optional)</label>
                    <input
                      id={`draft-job-due-${index}`}
                      style={FIELD}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_JOB_DUE_MINUTES}
                      value={draft.dueInMinutes}
                      onChange={(event) => updateDraft(index, { ...draft, dueInMinutes: event.target.value })}
                      placeholder="60"
                    />
                  </div>
                </div>
              ) : draft.type === "assignToMe" ? (
                <p style={{ gridColumn: "1 / 3", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                  Assign to whoever runs it — they take the enquiry&apos;s lead on the demand desk.
                </p>
              ) : draft.type === "addNote" ? (
                <div style={{ gridColumn: "1 / 3" }}>
                  <label style={LABEL} htmlFor={`draft-note-${index}`}>Add a note</label>
                  <textarea
                    id={`draft-note-${index}`}
                    value={draft.text}
                    maxLength={MAX_NOTE_LENGTH}
                    onChange={(event) => updateDraft(index, { type: "addNote", text: event.target.value })}
                    style={{ ...FIELD, height: "64px", padding: "8px 10px", resize: "vertical" }}
                    placeholder="Called, left a voicemail."
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label style={LABEL} htmlFor={`draft-field-${index}`}>Set</label>
                    <select
                      id={`draft-field-${index}`}
                      style={FIELD}
                      value={draft.field}
                      onChange={(event) =>
                        // The value is cleared with the field, because a value
                        // valid for one enum is almost never valid for another.
                        updateDraft(index, { type: "setField", field: event.target.value, value: "" })
                      }
                    >
                      <option value="">Choose a field…</option>
                      {surface.fields.map((entry) => (
                        <option key={entry.key} value={entry.key}>{entry.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={LABEL} htmlFor={`draft-value-${index}`}>To</label>
                    <ValueControl
                      id={`draft-value-${index}`}
                      field={surface.fields.find((entry) => entry.key === draft.field)}
                      value={draft.value}
                      onChange={(value) => updateDraft(index, { type: "setField", field: draft.field, value })}
                    />
                  </div>
                </>
              )}
              <button
                type="button"
                style={GHOST}
                onClick={() => setDrafts((current) => current.filter((_, position) => position !== index))}
              >
                Remove
              </button>
            </div>
          ))}

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "10px" }}>
            <button
              type="button"
              style={GHOST}
              disabled={full || surface.fields.length === 0}
              onClick={() => setDrafts((current) => [...current, { type: "setField", field: "", value: "" }])}
            >
              Add a field change
            </button>
            {surface.noteField && (
              <button
                type="button"
                style={GHOST}
                disabled={full}
                onClick={() => setDrafts((current) => [...current, { type: "addNote", text: "" }])}
              >
                Add a note
              </button>
            )}
            <button
              type="button"
              style={GHOST}
              disabled={full}
              onClick={() =>
                setDrafts((current) => [...current, { type: "createJob", jobType: "followup", title: "", dueInMinutes: "" }])
              }
            >
              Add a job
            </button>
            {surface.canAssign && (
              <button
                type="button"
                style={GHOST}
                disabled={full || drafts.some((draft) => draft.type === "assignToMe")}
                onClick={() => setDrafts((current) => [...current, { type: "assignToMe" }])}
              >
                Assign to me
              </button>
            )}
            {surface.canEmail && templates.length > 0 && (
              <button
                type="button"
                style={GHOST}
                disabled={full}
                onClick={() => setDrafts((current) => [...current, { type: "email", templateKey: "" }])}
              >
                Add an email
              </button>
            )}
          </div>

          <div style={{ marginTop: "14px", maxWidth: "420px" }}>
            <label style={LABEL} htmlFor="macro-reason">Reason</label>
            <input
              id="macro-reason"
              name="reason"
              required
              minLength={8}
              style={FIELD}
              placeholder="Standardising the contacted step"
            />
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "4px" }}>
              At least 8 characters. It is written onto the audit row, not merely checked.
            </p>
          </div>

          <button
            type="submit"
            style={{ ...BUTTON, marginTop: "14px" }}
            disabled={pending || !canManage || drafts.length === 0 || incomplete}
          >
            {pending ? "Saving…" : "Save macro"}
          </button>
          <Notice result={saveResult} />
        </form>
      </Card>

      {macros.length > 0 && (
        <Card
          title="Test it on one record"
          hint="This is a real run, not a rehearsal — the macro engine has no dry run. It writes to the one row you name, inside the bulk engine, so it is recorded and its field changes are undoable for seven days. A job is really raised and an email really sent."
        >
          <form
            action={(formData) => {
              // `runMacroAction` takes the bulk targets as JSON, the same shape
              // the macro menu sends from a ledger selection — one entry here.
              formData.set(
                "targets",
                JSON.stringify([
                  { entityType: testMacro?.entityType ?? "", entityId: String(formData.get("entityId") ?? "").trim() },
                ]),
              );
              formData.set("surface", testMacro?.surface ?? "");
              startTransition(async () => settle(setTestResult)(await runMacroAction(formData)));
            }}
            style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", alignItems: "end" }}
          >
            <div>
              <label style={LABEL} htmlFor="test-macro">Macro</label>
              <select
                id="test-macro"
                name="macroId"
                style={FIELD}
                value={testMacroId}
                onChange={(event) => setTestMacroId(event.target.value)}
              >
                {macros.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {`${entry.surfaceLabel} — ${entry.name}${entry.enabled ? "" : " (off)"}`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={LABEL} htmlFor="test-id">
                {testMacro ? `${testMacro.entityType} id` : "Record id"}
              </label>
              <input id="test-id" name="entityId" required style={FIELD} placeholder="cuid from the row's URL" />
            </div>
            <div>
              <label style={LABEL} htmlFor="test-reason">Reason</label>
              <input id="test-reason" name="reason" required minLength={8} style={FIELD} placeholder="Checking the new macro" />
            </div>
            <button type="submit" style={BUTTON} disabled={pending || !canManage}>
              {pending ? "Running…" : "Run on one row"}
            </button>
          </form>
          <Notice result={testResult} />
        </Card>
      )}

      {macros.length > 0 && (
        <Card
          title="Switch one off, or delete it"
          hint="Switching off keeps the row, so the audit entries naming it still resolve. Delete only a macro nobody has run."
        >
          <form
            action={(formData) => {
              const macro = macros.find((entry) => entry.id === formData.get("id"));
              formData.set("surface", macro?.surface ?? "");
              const next = String(formData.get("next") ?? "");
              startTransition(async () => {
                const settled = settle(setManageResult);
                if (next === "delete") {
                  settled(await deleteMacroAction(formData));
                  return;
                }
                formData.set("enabled", next);
                settled(await setMacroEnabledAction(formData));
              });
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}
          >
            <div style={{ minWidth: "240px", flex: "1 1 240px" }}>
              <label style={LABEL} htmlFor="manage-macro">Macro</label>
              <select id="manage-macro" name="id" style={FIELD}>
                {macros.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {`${entry.surfaceLabel} — ${entry.name}`}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ minWidth: "140px" }}>
              <label style={LABEL} htmlFor="manage-next">Set to</label>
              <select id="manage-next" name="next" style={FIELD} defaultValue="false">
                <option value="false">Off</option>
                <option value="true">On</option>
                <option value="delete">Delete</option>
              </select>
            </div>
            <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
              <label style={LABEL} htmlFor="manage-reason">Reason</label>
              <input id="manage-reason" name="reason" required minLength={8} style={FIELD} placeholder="Replaced by a newer macro" />
            </div>
            <button type="submit" style={BUTTON} disabled={pending || !canManage}>
              Apply
            </button>
          </form>
          <Notice result={manageResult} />
        </Card>
      )}
    </>
  );
}

/**
 * The right control for the field being set.
 *
 * An enum field gets its own values and a boolean gets true/false, because
 * `parseMacroActions` rejects anything else — and a macro refused on save with
 * `"contacted " is not a valid Status` is a typo the operator should never have
 * been able to make.
 */
function ValueControl({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: SurfaceOption["fields"][number] | undefined;
  value: string;
  onChange: (value: string) => void;
}) {
  if (!field) {
    return <input id={id} style={FIELD} value={value} disabled placeholder="Choose a field first" />;
  }
  if (field.type === "enum" && field.options) {
    return (
      <select id={id} style={FIELD} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose…</option>
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }
  if (field.type === "boolean") {
    return (
      <select id={id} style={FIELD} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose…</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  }
  return (
    <input
      id={id}
      style={FIELD}
      type={field.type === "number" ? "number" : "text"}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={field.label}
    />
  );
}
