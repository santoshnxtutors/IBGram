"use client";

import { useState, useTransition } from "react";

import {
  createCampaignAction,
  setCampaignStateAction,
  type ReplyActionResult,
} from "../_lib/reply-actions";

/**
 * Building a campaign, and deciding whether it is rehearsing or sending.
 *
 * Two forms, split along the line that matters: creating one is cheap and
 * reversible, and taking one out of rehearsal is the single action on this page
 * that reaches a real inbox. So the second form asks for a typed reason, and
 * asks for it in the same breath as the switch rather than behind a dialog that
 * can be dismissed without reading.
 */

export type ViewOption = {
  id: string;
  name: string;
  surfaceLabel: string;
  filterCount: number;
  /** Null for your own views, so the menu does not repeat you back at you. */
  ownerLabel: string | null;
};

type Campaign = { id: string; name: string; enabled: boolean; dryRun: boolean };

/**
 * The templates the picker offers.
 *
 * `EMAIL_TEMPLATES` in `src/lib/automation/actions.ts` is the real allow-list
 * and is not exported, so this is a menu, not a validator — the executor still
 * refuses an unknown key and names the ones it knows. Keeping the check in one
 * place is deliberate: two validators drift, and the one that drifts quietly is
 * always the one in the UI.
 */
const TEMPLATES: Array<{ key: string; label: string }> = [
  { key: "tutor.verification_nudge", label: "Tutor — finish verification" },
  { key: "tutor.profile-reminder", label: "Tutor — complete your profile (1st)" },
  { key: "tutor.profile-reminder.2", label: "Tutor — complete your profile (2nd)" },
  { key: "package.low_balance", label: "Student — package running low" },
  { key: "review.request", label: "Student — how was your class?" },
  { key: "demo.reminder", label: "Student — demo coming up" },
];

const INTERVALS: Array<{ minutes: number; label: string }> = [
  { minutes: 60, label: "Hourly" },
  { minutes: 360, label: "Every 6 hours" },
  { minutes: 1440, label: "Daily" },
  { minutes: 10_080, label: "Weekly" },
];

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

function Notice({ result }: { result: ReplyActionResult | null }) {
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

export function CampaignsClient({ views, campaigns }: { views: ViewOption[]; campaigns: Campaign[] }) {
  const [createResult, setCreateResult] = useState<ReplyActionResult | null>(null);
  const [stateResult, setStateResult] = useState<ReplyActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  // Held in state only so the sentence below the menu can name the chosen view
  // and the reason box can appear exactly when it is required.
  const [viewId, setViewId] = useState("");
  const [mode, setMode] = useState("dry");

  const chosen = views.find((view) => view.id === viewId) ?? null;
  const goingLive = mode === "live";

  return (
    <>
      <Card
        title="Build a campaign"
        hint="It starts rehearsing, always. Read its runs, then send for real from the form below."
      >
        {views.length === 0 ? (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            No saved view is available to aim at. Only views on the tutor and student tables can be an audience — the
            executor has no email address for a lead, whose details live on whichever intake row it came from. Filter
            one of those two tables to the people you mean, save the view, then come back.
          </p>
        ) : (
          <form
            action={(formData) => {
              startTransition(async () => setCreateResult(await createCampaignAction(formData)));
            }}
          >
            <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
              <div>
                <label style={LABEL} htmlFor="campaign-name">Name</label>
                <input
                  id="campaign-name"
                  name="name"
                  required
                  maxLength={120}
                  style={FIELD}
                  placeholder="Unverified tutors — weekly nudge"
                />
              </div>
              <div>
                <label style={LABEL} htmlFor="campaign-view">Audience (saved view)</label>
                <select
                  id="campaign-view"
                  name="viewId"
                  required
                  style={FIELD}
                  value={viewId}
                  onChange={(event) => setViewId(event.target.value)}
                >
                  <option value="">Choose…</option>
                  {views.map((view) => (
                    <option key={view.id} value={view.id}>
                      {view.surfaceLabel} · {view.name}
                      {view.ownerLabel ? ` (${view.ownerLabel})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={LABEL} htmlFor="campaign-template">Message</label>
                <select id="campaign-template" name="templateKey" required style={FIELD} defaultValue="">
                  <option value="">Choose…</option>
                  {TEMPLATES.map((template) => (
                    <option key={template.key} value={template.key}>{template.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={LABEL} htmlFor="campaign-interval">How often</label>
                <select id="campaign-interval" name="everyMinutes" style={FIELD} defaultValue={1440}>
                  {INTERVALS.map((interval) => (
                    <option key={interval.minutes} value={interval.minutes}>{interval.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={LABEL} htmlFor="campaign-ceiling">Runs per hour, at most</label>
                <input
                  id="campaign-ceiling"
                  name="hourlyCeiling"
                  type="number"
                  min={1}
                  max={10000}
                  defaultValue={200}
                  style={FIELD}
                />
              </div>
            </div>

            {chosen && (
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginTop: "12px" }}>
                {chosen.filterCount === 0 ? (
                  <span style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                    “{chosen.name}” has no filters, so its audience is the whole table. Add a filter to the view first —
                    this will be refused.
                  </span>
                ) : (
                  <>
                    “{chosen.name}” contributes {chosen.filterCount}{" "}
                    {chosen.filterCount === 1 ? "filter" : "filters"}, copied into the campaign now. Editing the view
                    later will not change this campaign.
                  </>
                )}
              </p>
            )}

            <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
              {pending ? "Saving…" : "Create, rehearsing"}
            </button>
            <Notice result={createResult} />
          </form>
        )}
      </Card>

      {campaigns.length > 0 && (
        <Card
          title="Pause, rehearse or send for real"
          hint="Leaving rehearsal is the point at which real people are emailed, so it needs a reason — recorded on the audit row."
        >
          <form
            action={(formData) => {
              startTransition(async () => setStateResult(await setCampaignStateAction(formData)));
            }}
          >
            <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
              <div>
                <label style={LABEL} htmlFor="state-campaign">Campaign</label>
                <select id="state-campaign" name="id" style={FIELD}>
                  {campaigns.map((campaign) => (
                    <option key={campaign.id} value={campaign.id}>
                      {campaign.name}
                      {!campaign.enabled ? " (paused)" : campaign.dryRun ? " (rehearsing)" : " (live)"}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={LABEL} htmlFor="state-mode">Set to</label>
                <select
                  id="state-mode"
                  style={FIELD}
                  value={mode}
                  onChange={(event) => setMode(event.target.value)}
                >
                  <option value="dry">Rehearsing — logs what it would send</option>
                  <option value="live">Live — sends real email</option>
                  <option value="paused">Paused — does nothing</option>
                </select>
                {/* The action reads two booleans rather than a mode string, so
                    the same endpoint serves the rule builder if it ever wants
                    it. Mapping here keeps the menu readable. */}
                <input type="hidden" name="enabled" value={mode === "paused" ? "false" : "true"} />
                <input type="hidden" name="dryRun" value={mode === "live" ? "false" : "true"} />
              </div>
              {goingLive && (
                <div>
                  <label style={LABEL} htmlFor="state-reason">Reason</label>
                  <input
                    id="state-reason"
                    name="reason"
                    style={FIELD}
                    minLength={8}
                    required
                    placeholder="Dry run traces reviewed, audience is 41 tutors"
                  />
                </div>
              )}
            </div>

            {goingLive && (
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-warn)", fontWeight: 600, marginTop: "10px" }}>
                From the next tick this campaign emails everybody its conditions match, every time they match. Check the
                run log first.
              </p>
            )}

            <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
              {pending ? "Applying…" : "Apply"}
            </button>
            <Notice result={stateResult} />
          </form>
        </Card>
      )}
    </>
  );
}
