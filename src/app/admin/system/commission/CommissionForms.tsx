"use client";

import { useState, useTransition } from "react";

import {
  createCommissionRuleAction,
  previewCommissionAction,
  toggleCommissionRuleAction,
  type CommissionActionResult,
  type PreviewResult,
} from "./actions";

/**
 * Writing a commission rule, and checking it before it prices anything.
 *
 * The preview is the part that earns its place, for the same reason the
 * routing console has one: a rate is otherwise only ever proved by the next
 * payout, and by then the wrong figure has been approved and paid. "What rate
 * would this tutor get for this subject today?" is answered by the same
 * `resolveCommission` the payout run uses, and writes nothing.
 *
 * Amounts are typed as text and parsed as Decimals on the server. Nothing here
 * multiplies, adds or rounds a rate: a percentage that passed through a
 * JavaScript number on its way to the database is a percentage nobody can
 * reconcile afterwards.
 */

type Option = { value: string; label: string; detail?: string };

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
      {hint && <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>{hint}</p>}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: CommissionActionResult | null }) {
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

export function CommissionForms({
  mayEdit,
  scopes,
  appliesTo,
  rules,
}: {
  /** False without money.approve: only the preview is drawn, since every write would be refused. */
  mayEdit: boolean;
  scopes: Option[];
  appliesTo: Option[];
  rules: Array<{ id: string; label: string; enabled: boolean }>;
}) {
  const [ruleResult, setRuleResult] = useState<CommissionActionResult | null>(null);
  const [toggleResult, setToggleResult] = useState<CommissionActionResult | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [pending, startTransition] = useTransition();

  // Held in state only so the "which one" field can say what it wants; the
  // value itself is submitted straight from the form.
  const [scope, setScope] = useState(scopes[0]?.value ?? "global");
  const needsRef = scope !== "global";

  return (
    <>
      {mayEdit && (
        <Card
          title="Add a rule"
          hint="The lowest order number wins. At the same number the narrowest rule wins — a tutor rule beats a subject rule beats a city rule beats the global one."
        >
          <form
            action={(formData) => {
              startTransition(async () => setRuleResult(await createCommissionRuleAction(formData)));
            }}
          >
            <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
              <div>
                <label style={LABEL} htmlFor="rule-scope">Applies to</label>
                <select
                  id="rule-scope"
                  name="scope"
                  style={FIELD}
                  value={scope}
                  onChange={(event) => setScope(event.target.value)}
                >
                  {scopes.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              {needsRef && (
                <div>
                  <label style={LABEL} htmlFor="rule-ref">Which one</label>
                  <input
                    id="rule-ref"
                    name="refId"
                    required
                    style={FIELD}
                    placeholder={scope === "city" ? "gurgaon" : scope === "tutor" ? "tutor id" : "Physics"}
                  />
                </div>
              )}
              <div>
                <label style={LABEL} htmlFor="rule-percentage">Rate %</label>
                <input id="rule-percentage" name="percentage" required inputMode="decimal" style={FIELD} placeholder="20" />
              </div>
              <div>
                <label style={LABEL} htmlFor="rule-flat">Flat fee (optional)</label>
                <input id="rule-flat" name="flatFee" inputMode="decimal" style={FIELD} placeholder="0" />
              </div>
              <div>
                <label style={LABEL} htmlFor="rule-applies">On</label>
                <select id="rule-applies" name="appliesTo" style={FIELD}>
                  {appliesTo.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={LABEL} htmlFor="rule-priority">Order</label>
                <input id="rule-priority" name="priority" type="number" min={0} max={10000} defaultValue={100} style={FIELD} />
              </div>
              <div>
                <label style={LABEL} htmlFor="rule-from">In force from</label>
                <input id="rule-from" name="effectiveFrom" type="date" style={FIELD} />
              </div>
              <div>
                <label style={LABEL} htmlFor="rule-to">Until (optional)</label>
                <input id="rule-to" name="effectiveTo" type="date" style={FIELD} />
              </div>
            </div>

            <div style={{ marginTop: "12px" }}>
              <label style={LABEL} htmlFor="rule-note">Note</label>
              <input id="rule-note" name="note" style={FIELD} placeholder="Why this rate — the person reading a statement in six months." />
            </div>

            <div style={{ marginTop: "12px" }}>
              <label style={LABEL} htmlFor="rule-reason">
                Reason (required, 8 characters or more)
              </label>
              {/* Separate from the note. The note explains the RATE to whoever
                  reads a statement later; this explains the CHANGE, is recorded
                  verbatim on the audit row, and is what the server checks.
                  A rate change reprices every future earning, so it carries the
                  same bar as approving a refund. */}
              <input
                id="rule-reason"
                name="reason"
                required
                minLength={8}
                style={FIELD}
                placeholder="Why the rate is changing, and who agreed it."
              />
            </div>


            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                marginTop: "14px",
                fontSize: "var(--ac-text-sm)",
                color: "var(--ac-ink-2)",
              }}
            >
              <input type="checkbox" name="enabled" defaultChecked /> Live straight away
            </label>

            <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
              {pending ? "Saving…" : "Add rule"}
            </button>
            <Notice result={ruleResult} />
          </form>
        </Card>
      )}

      <Card
        title="What rate would this earn?"
        hint="A dry run against the live rules. Leave a field blank to leave it unknown — that is how an earning with no city or no subject resolves."
      >
        <form
          action={(formData) => {
            startTransition(async () => setPreview(await previewCommissionAction(formData)));
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            <input name="tutorId" style={FIELD} placeholder="Tutor id" aria-label="Preview tutor id" />
            <input name="citySlug" style={FIELD} placeholder="City slug" aria-label="Preview city slug" />
            <input name="subject" style={FIELD} placeholder="Subject" aria-label="Preview subject" />
            <select name="appliesTo" style={FIELD} aria-label="Preview applies to">
              {appliesTo.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <input name="on" type="date" style={FIELD} aria-label="Preview date" />
          </div>
          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Checking…" : "Check the rate"}
          </button>
        </form>

        {preview && (
          <p
            role="status"
            style={{
              marginTop: "10px",
              fontSize: "var(--ac-text-sm)",
              fontWeight: 600,
              color: preview.ok && !preview.preview.isDefault ? "var(--ac-ok)" : "var(--ac-warn)",
            }}
          >
            {preview.ok
              ? `${preview.preview.percentage}%${preview.preview.flatFee ? ` plus ${preview.preview.flatFee}` : ""} — ${preview.preview.source}${preview.preview.note ? ` (${preview.preview.note})` : ""}`
              : preview.error}
          </p>
        )}
      </Card>

      {mayEdit && rules.length > 0 && (
        <Card
          title="Turn a rule off"
          hint="Disabled rather than deleted: a statement that cited this rule still has to resolve it when somebody asks how a figure was reached."
        >
          <form
            action={(formData) => {
              startTransition(async () => setToggleResult(await toggleCommissionRuleAction(formData)));
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}
          >
            <div style={{ minWidth: "240px", flex: "1 1 240px" }}>
              <label style={LABEL} htmlFor="toggle-rule">Rule</label>
              <select id="toggle-rule" name="id" style={FIELD}>
                {rules.map((rule) => (
                  <option key={rule.id} value={rule.id}>{rule.label}</option>
                ))}
              </select>
            </div>
            <div style={{ minWidth: "140px" }}>
              <label style={LABEL} htmlFor="toggle-next">Set to</label>
              <select id="toggle-next" name="next" style={FIELD} defaultValue="false">
                <option value="false">Off</option>
                <option value="true">On</option>
              </select>
            </div>
            <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
              <label style={LABEL} htmlFor="toggle-reason">Reason</label>
              {/* Turning a rule off changes what every future earning is split
                  at, so it is confirmed like any other money decision. */}
              <input
                id="toggle-reason"
                name="reason"
                required
                minLength={8}
                style={FIELD}
                placeholder="Why this rule is changing."
              />
            </div>
            <button type="submit" style={BUTTON} disabled={pending}>Apply</button>
          </form>
          <Notice result={toggleResult} />
        </Card>
      )}
    </>
  );
}
