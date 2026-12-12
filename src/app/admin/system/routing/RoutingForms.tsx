"use client";

import { useState, useTransition } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import {
  createRuleAction,
  previewRoutingAction,
  savePolicyAction,
  toggleRuleAction,
  type PreviewResult,
  type RoutingActionResult,
} from "../../_lib/routing-actions";

/**
 * Writing a routing rule, and checking it before it is live.
 *
 * The preview is the part that earns its place. A rule is only ever proved by
 * the next real enquiry, and if it is wrong that enquiry has already gone to
 * the wrong queue — so an operator needs to ask "where would this land?"
 * without creating anything. `previewRoutingAction` answers exactly that and
 * writes nothing.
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
      {hint && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>{hint}</p>
      )}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: RoutingActionResult | null }) {
  if (!result) return null;
  const ok = result.ok;
  return (
    <p
      role="status"
      style={{
        marginTop: "10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {ok ? result.message : result.error}
    </p>
  );
}

export function RoutingForms({
  staff,
  teams,
  strategies,
  rules,
}: {
  staff: Array<{ id: string; label: string }>;
  teams: Array<{ id: string; name: string }>;
  strategies: Option[];
  rules: Array<{ id: string; name: string; priority: number }>;
}) {
  const [ruleResult, setRuleResult] = useState<RoutingActionResult | null>(null);
  const [policyResult, setPolicyResult] = useState<RoutingActionResult | null>(null);
  const [toggleResult, setToggleResult] = useState<RoutingActionResult | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [pending, startTransition] = useTransition();

  // `strategy` is held in state only so the "named" person field can appear
  // when it is relevant; everything else is submitted straight from the form.
  const [strategy, setStrategy] = useState(strategies[0]?.value ?? "least-loaded");
  // Held for the same reason: a support conversation has no facets to match.
  const [surface, setSurface] = useState("leads");
  const people = staff.map((s) => ({ value: s.id, label: s.label }));

  return (
    <>
      <Card
        title="Add a rule"
        hint="Leave a facet blank to match anything. A rule with every facet blank is the catch-all — give it the highest order number so it is tried last."
      >
        <form
          action={(formData) => {
            startTransition(async () => setRuleResult(await createRuleAction(formData)));
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <div>
              <label style={LABEL} htmlFor="rule-surface">Queue</label>
              <select
                id="rule-surface"
                name="surface"
                style={FIELD}
                value={surface}
                onChange={(e) => setSurface(e.target.value)}
              >
                <option value="leads">New enquiries</option>
                <option value="support">Support conversations</option>
              </select>
            </div>
            <div>
              <label style={LABEL} htmlFor="rule-name">Name</label>
              <input id="rule-name" name="name" required style={FIELD} placeholder="Gurgaon physics" />
            </div>
            <div>
              <label style={LABEL} htmlFor="rule-priority">Order</label>
              <input id="rule-priority" name="priority" type="number" defaultValue={100} min={0} max={10000} style={FIELD} />
            </div>
            <div>
              <label style={LABEL} htmlFor="rule-strategy">Sends to</label>
              <select
                id="rule-strategy"
                name="strategy"
                style={FIELD}
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
              >
                {strategies.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
            {strategy === "named" ? (
              <div>
                <label style={LABEL} htmlFor="rule-staff">Person</label>
                <SearchSelect
                  id="rule-staff"
                  name="targetStaffId"
                  label="Person"
                  options={people}
                  placeholder="Choose…"
                  searchPlaceholder={`Search ${staff.length} people by name`}
                  className="w-full"
                  style={FIELD}
                  menuClassName={AC_MENU}
                />
              </div>
            ) : (
              <div>
                <label style={LABEL} htmlFor="rule-team">Team</label>
                <select id="rule-team" name="targetTeamId" style={FIELD}>
                  <option value="">Everyone available</option>
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {surface === "support" ? (
            <p style={{ marginTop: "14px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              A support conversation has no subject, city or value to match, so a support rule takes every new
              one, and only people who can reply in the inbox are given one. The first live support rule decides.
            </p>
          ) : (
            <>
              <p style={{ ...LABEL, marginTop: "14px", marginBottom: "6px" }}>Matches</p>
              <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
                <input name="subject" style={FIELD} placeholder="Subject" aria-label="Subject" />
                <input name="curriculum" style={FIELD} placeholder="Curriculum" aria-label="Curriculum" />
                <input name="city" style={FIELD} placeholder="City" aria-label="City" />
                <input name="language" style={FIELD} placeholder="Language" aria-label="Language" />
                <input name="valueMin" type="number" style={FIELD} placeholder="Value from" aria-label="Value from" />
                <input name="valueMax" type="number" style={FIELD} placeholder="Value under" aria-label="Value under" />
              </div>
            </>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "14px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            <input type="checkbox" name="enabled" defaultChecked /> Live straight away
          </label>

          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Saving…" : "Add rule"}
          </button>
          <Notice result={ruleResult} />
        </form>
      </Card>

      <Card
        title="Where would this land?"
        hint="A dry run. Describe an enquiry and see which rule claims it — nothing is created."
      >
        <form
          action={(formData) => {
            startTransition(async () => setPreview(await previewRoutingAction(formData)));
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            <input name="subject" style={FIELD} placeholder="Subject" aria-label="Preview subject" />
            <input name="curriculum" style={FIELD} placeholder="Curriculum" aria-label="Preview curriculum" />
            <input name="city" style={FIELD} placeholder="City" aria-label="Preview city" />
            <input name="language" style={FIELD} placeholder="Language" aria-label="Preview language" />
            <input name="value" type="number" style={FIELD} placeholder="Value" aria-label="Preview value" />
          </div>
          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Checking…" : "Check"}
          </button>
        </form>
        {preview && (
          <p
            role="status"
            style={{
              marginTop: "10px",
              fontSize: "var(--ac-text-sm)",
              fontWeight: 600,
              color: preview.ok && preview.ruleId ? "var(--ac-ok)" : "var(--ac-warn)",
            }}
          >
            {preview.ok ? preview.ruleName : preview.error}
            {preview.ok && preview.strategy ? ` — ${preview.strategy}` : ""}
          </p>
        )}
      </Card>

      <Card
        title="Set an SLA"
        hint="The clock runs from arrival to the first response. Saving replaces the current policy; later stages are tracked with a next action on the demand desk."
      >
        <form
          action={(formData) => {
            startTransition(async () => setPolicyResult(await savePolicyAction(formData)));
          }}
        >
          <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
            <div>
              <label style={LABEL} htmlFor="policy-name">Name</label>
              <input id="policy-name" name="name" required style={FIELD} placeholder="New enquiry" />
            </div>
            <div>
              {/* The only stage with a clock: ingest stamps it, and leaving "new" stops it. */}
              <label style={LABEL} htmlFor="policy-stage">Stage</label>
              <input id="policy-stage" name="stage" readOnly value="new" style={FIELD} />
            </div>
            <div>
              <label style={LABEL} htmlFor="policy-minutes">Minutes</label>
              <input id="policy-minutes" name="minutes" type="number" min={1} defaultValue={60} style={FIELD} />
            </div>
            <div>
              <label style={LABEL} htmlFor="policy-escalate">Escalates to</label>
              <SearchSelect
                id="policy-escalate"
                name="escalateToId"
                label="Escalates to"
                options={[...people, { value: "", label: "Every lead", pinned: true }]}
                placeholder="Every lead"
                searchPlaceholder={`Search ${staff.length} people by name`}
                className="w-full"
                style={FIELD}
                menuClassName={AC_MENU}
              />
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", marginTop: "14px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input type="checkbox" name="businessHoursOnly" defaultChecked /> Count business hours only
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <input type="checkbox" name="enabled" defaultChecked /> Live
            </label>
          </div>
          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Saving…" : "Save policy"}
          </button>
          <Notice result={policyResult} />
        </form>
      </Card>

      {rules.length > 0 && (
        <Card title="Turn a rule off" hint="Disabled rather than deleted, so the audit rows naming it still resolve.">
          <form
            action={(formData) => {
              startTransition(async () => setToggleResult(await toggleRuleAction(formData)));
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}
          >
            <div style={{ minWidth: "220px", flex: "1 1 220px" }}>
              <label style={LABEL} htmlFor="toggle-rule">Rule</label>
              <select id="toggle-rule" name="id" style={FIELD}>
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>{`${r.priority} — ${r.name}`}</option>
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
            <button type="submit" style={BUTTON} disabled={pending}>Apply</button>
          </form>
          <Notice result={toggleResult} />
        </Card>
      )}
    </>
  );
}
