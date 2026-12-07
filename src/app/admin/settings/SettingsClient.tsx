"use client";

import { useState, useTransition } from "react";

import { saveSettingsAction, type SettingsResult } from "../_lib/settings-admin";

/**
 * The editing half of /admin/settings.
 *
 * ## What this file must never import
 *
 * Anything that reaches `@/lib/db` or `@/lib/settings/store`, both of which
 * carry `import "server-only"` — a value import from here takes every page in
 * the group to a 500, and this project has shipped that twice. It does not
 * import `@/lib/settings/types` either, even though that module is free of the
 * directive: it reaches `@/lib/money/decimal` and therefore `@prisma/client`,
 * which has no business in a browser bundle. Everything it needs arrives as
 * props, as JSON, from the server page.
 *
 * `../_lib/settings-admin` IS imported, and that is fine: a `"use server"`
 * module is an RPC boundary, not a server module pulled into the bundle.
 *
 * ## One renderer, six groups
 *
 * The groups differ only in their fields, so the fields are data and there is
 * one form. Six hand-written forms would be six places to forget the reason
 * box, and the reason box is the thing that puts a sentence on the audit row.
 */

/* -------------------------------------------------------------------------- */
/* Field specs                                                                */
/* -------------------------------------------------------------------------- */

export type Field =
  | { kind: "text"; name: string; label: string; hint?: string; placeholder?: string }
  | { kind: "textarea"; name: string; label: string; hint?: string }
  | { kind: "number"; name: string; label: string; hint?: string; min: number; max: number; step?: number; suffix?: string }
  | { kind: "select"; name: string; label: string; hint?: string; options: ReadonlyArray<{ value: string; label: string }> }
  | { kind: "toggle"; name: string; label: string; hint?: string }
  | { kind: "days"; name: string; label: string; hint?: string };

export type Draft = Record<string, string | number | boolean | number[]>;

/** `requireConfirmed` refuses anything shorter. Stated so the form can too. */
const REASON_MIN = 8;

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/* -------------------------------------------------------------------------- */
/* Styles — the console's own tokens, never a second visual language          */
/* -------------------------------------------------------------------------- */

const CARD: React.CSSProperties = {
  border: "1px solid var(--ac-line)",
  borderRadius: "var(--ac-radius)",
  background: "var(--ac-surface)",
  padding: "16px",
  marginBottom: "20px",
};

const FIELD: React.CSSProperties = {
  height: "40px",
  width: "100%",
  minWidth: 0,
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "0 10px",
  fontSize: "var(--ac-text-sm)",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 700,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const HINT: React.CSSProperties = {
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-3)",
  marginTop: "4px",
};

const BUTTON: React.CSSProperties = {
  height: "40px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 700,
  border: "none",
  cursor: "pointer",
};

/* -------------------------------------------------------------------------- */
/* The form                                                                   */
/* -------------------------------------------------------------------------- */

/** Order-insensitive for the day picker; plain equality for everything else. */
function sameValue(a: Draft[string], b: Draft[string]): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const left = [...a].sort((x, y) => x - y);
    const right = [...b].sort((x, y) => x - y);
    return left.every((day, index) => day === right[index]);
  }
  return a === b;
}

export function SettingsGroupForm({
  group,
  title,
  lede,
  fields,
  initial,
  defaults,
  version,
  unreadable,
  readOnly,
  money,
  footnote,
}: {
  group: string;
  title: string;
  lede: string;
  fields: readonly Field[];
  initial: Draft;
  defaults: Draft;
  version: string | null;
  unreadable: boolean;
  /** True when the table is missing — the form is shown, but cannot save. */
  readOnly: boolean;
  /** Money-affecting: the save button says so, and the reason box is required. */
  money?: boolean;
  footnote?: React.ReactNode;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<SettingsResult | null>(null);
  const [pending, startTransition] = useTransition();

  const set = (name: string, value: Draft[string]) => {
    setDraft((previous) => ({ ...previous, [name]: value }));
    setResult(null);
  };

  const dirty = fields.some((field) => !sameValue(draft[field.name], initial[field.name]));
  const atDefaults = fields.every((field) => sameValue(draft[field.name], defaults[field.name]));
  const canSave = !readOnly && dirty && reason.trim().length >= REASON_MIN && !pending;

  return (
    <section style={CARD} aria-labelledby={`settings-${group}`}>
      <h2 id={`settings-${group}`} className="ac-section" style={{ marginBottom: "2px" }}>
        {title}
      </h2>
      <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", marginBottom: "12px" }}>{lede}</p>

      {unreadable && (
        <p
          role="status"
          style={{
            fontSize: "var(--ac-text-xs)",
            fontWeight: 700,
            color: "var(--ac-danger)",
            marginBottom: "10px",
          }}
        >
          A value is stored for this group that does not match the shape above, so the built-in default is in
          force and the fields below show it. Saving replaces the unreadable row.
        </p>
      )}

      <form
        action={() => {
          startTransition(async () => {
            const next = await saveSettingsAction({
              group,
              value: draft,
              reason,
              expectedVersion: version,
            });
            setResult(next);
            if (next.ok) setReason("");
          });
        }}
      >
        {/* One column on a phone, two from 640px. No horizontal scroll at 360. */}
        <div
          style={{
            display: "grid",
            gap: "12px",
            gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
          }}
        >
          {fields.map((field) => (
            <FieldInput
              key={field.name}
              group={group}
              field={field}
              value={draft[field.name]}
              disabled={readOnly || pending}
              onChange={(value) => set(field.name, value)}
            />
          ))}
        </div>

        {footnote && (
          <div style={{ ...HINT, marginTop: "12px", lineHeight: 1.5 }}>{footnote}</div>
        )}

        <div style={{ marginTop: "14px" }}>
          <label style={LABEL} htmlFor={`reason-${group}`}>
            Why this change ({REASON_MIN} characters or more — it goes on the audit row)
          </label>
          <input
            id={`reason-${group}`}
            value={reason}
            disabled={readOnly || pending}
            onChange={(event) => setReason(event.target.value)}
            style={FIELD}
            placeholder={money ? "Board approved the new fee from April" : "Agreed at the Monday operations call"}
          />
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", marginTop: "12px" }}>
          <button
            type="submit"
            disabled={!canSave}
            style={{ ...BUTTON, opacity: canSave ? 1 : 0.5, cursor: canSave ? "pointer" : "not-allowed" }}
          >
            {pending ? "Saving…" : money ? "Confirm and save" : "Save"}
          </button>
          <button
            type="button"
            disabled={readOnly || pending || atDefaults}
            onClick={() => {
              setDraft({ ...defaults });
              setResult(null);
            }}
            style={{
              ...BUTTON,
              background: "var(--ac-surface)",
              color: "var(--ac-ink-2)",
              border: "1px solid var(--ac-line-strong)",
              opacity: readOnly || pending || atDefaults ? 0.5 : 1,
            }}
          >
            Fill with the built-in default
          </button>
          {!dirty && !pending && (
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Nothing changed yet.</span>
          )}
          {dirty && reason.trim().length < REASON_MIN && !pending && (
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              Write a reason to enable saving.
            </span>
          )}
        </div>

        {result && (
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
        )}
      </form>
    </section>
  );
}

function FieldInput({
  group,
  field,
  value,
  disabled,
  onChange,
}: {
  group: string;
  field: Field;
  value: Draft[string];
  disabled: boolean;
  onChange: (value: Draft[string]) => void;
}) {
  // Scoped by group: a DOM id is global, and two groups are free to name a
  // field the same thing. A shared id points every label at one input.
  const id = `settings-${group}-${field.name}`;

  if (field.kind === "toggle") {
    return (
      <div>
        <label
          htmlFor={id}
          style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
        >
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked)}
            style={{ width: "18px", height: "18px", accentColor: "var(--ac-navy-500)" }}
          />
          <span style={{ fontWeight: 600 }}>{field.label}</span>
        </label>
        {field.hint && <p style={HINT}>{field.hint}</p>}
      </div>
    );
  }

  if (field.kind === "days") {
    const days = Array.isArray(value) ? value : [];
    return (
      <div style={{ gridColumn: "1 / -1" }}>
        <span style={LABEL} id={`${id}-label`}>
          {field.label}
        </span>
        <div
          role="group"
          aria-labelledby={`${id}-label`}
          style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}
        >
          {DAY_SHORT.map((label, day) => {
            const on = days.includes(day);
            return (
              <button
                key={label}
                type="button"
                disabled={disabled}
                aria-pressed={on}
                onClick={() =>
                  onChange(on ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b))
                }
                style={{
                  height: "36px",
                  minWidth: "52px",
                  borderRadius: "var(--ac-radius-sm)",
                  border: `1px solid ${on ? "var(--ac-navy-500)" : "var(--ac-line-strong)"}`,
                  background: on ? "var(--ac-navy-500)" : "var(--ac-surface)",
                  color: on ? "var(--ac-ink-on-fill)" : "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-xs)",
                  fontWeight: 700,
                  cursor: disabled ? "not-allowed" : "pointer",
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        {field.hint && <p style={HINT}>{field.hint}</p>}
      </div>
    );
  }

  return (
    <div style={field.kind === "textarea" ? { gridColumn: "1 / -1" } : undefined}>
      <label style={LABEL} htmlFor={id}>
        {field.label}
      </label>
      {field.kind === "select" ? (
        <select
          id={id}
          value={String(value ?? "")}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          style={FIELD}
        >
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.kind === "textarea" ? (
        <textarea
          id={id}
          value={String(value ?? "")}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          style={{ ...FIELD, height: "auto", padding: "8px 10px", resize: "vertical" }}
        />
      ) : field.kind === "number" ? (
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <input
            id={id}
            type="number"
            inputMode="decimal"
            value={value === "" || value === undefined ? "" : String(value)}
            min={field.min}
            max={field.max}
            step={field.step ?? 1}
            disabled={disabled}
            onChange={(event) => {
              const raw = event.target.value;
              // Empty is kept as a string so the box can be cleared while
              // typing; the server rejects it, which is where validation lives.
              onChange(raw === "" ? "" : Number(raw));
            }}
            style={FIELD}
          />
          {field.suffix && (
            <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", whiteSpace: "nowrap" }}>
              {field.suffix}
            </span>
          )}
        </div>
      ) : (
        <input
          id={id}
          type="text"
          value={String(value ?? "")}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          style={FIELD}
        />
      )}
      {field.hint && <p style={HINT}>{field.hint}</p>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* The six groups                                                             */
/* -------------------------------------------------------------------------- */

/**
 * What each group lets you edit.
 *
 * The field names ARE the stored shape. `settings-fields.test.ts` asserts that
 * every group's names match `SETTINGS_DEFAULTS` exactly, because a typo here is
 * not cosmetic: a missing name posts an object with a key absent and the save
 * is refused over a field the operator cannot see, while a stray name posts a
 * key the schema strips, so the box they typed into does nothing at all.
 */
export const SETTINGS_FIELDS: Record<string, readonly Field[]> = {
  site: [
    { kind: "text", name: "name", label: "Site name" },
    { kind: "text", name: "domain", label: "Production domain", hint: "A full URL, including https://." },
    { kind: "text", name: "contactEmail", label: "Contact email" },
    { kind: "text", name: "supportPhone", label: "Support phone", placeholder: "Leave blank if there is none" },
    { kind: "text", name: "supportHours", label: "Support hours, as families should read them" },
  ],
  seo: [
    {
      kind: "select",
      name: "robots",
      label: "Default robots behaviour",
      options: [
        { value: "index", label: "index — pages are indexable unless a page says otherwise" },
        { value: "noindex", label: "noindex — keep pages out of search by default" },
      ],
    },
    { kind: "text", name: "titleSuffix", label: "Title suffix" },
    { kind: "text", name: "ogImage", label: "Default OG image path" },
    {
      kind: "textarea",
      name: "defaultDescription",
      label: "Default meta description",
      hint: "Used where a page has none of its own. Blank is fine.",
    },
  ],
  businessHours: [
    { kind: "number", name: "startHour", label: "Opens at", min: 0, max: 23, suffix: ":00" },
    { kind: "number", name: "endHour", label: "Closes at", min: 0, max: 23, suffix: ":00" },
    {
      kind: "days",
      name: "workingDays",
      label: "Working days",
      hint: "The SLA clock does not run outside these days and hours, so a lead arriving on a Sunday evening is not late on Monday morning.",
    },
  ],
  cancellation: [
    { kind: "number", name: "freeHours", label: "Free-cancellation notice", min: 0, max: 720, suffix: "hours before the class" },
    { kind: "number", name: "lateFeePercent", label: "Late-cancellation fee", min: 0, max: 100, suffix: "% of the class value" },
    { kind: "number", name: "noShowFeePercent", label: "No-show fee", min: 0, max: 100, suffix: "% of the class value" },
    {
      kind: "toggle",
      name: "consumesSession",
      label: "A late cancellation also uses the session from the package",
      hint: "Separate from the fee on purpose. Charging the fee AND taking the session is two punishments, and doing it by accident is the kind of thing that reaches a review site.",
    },
  ],
  maintenance: [
    { kind: "toggle", name: "on", label: "Maintenance mode is on" },
    {
      kind: "textarea",
      name: "message",
      label: "What families and tutors are told",
      hint: "Blank falls back to a neutral sentence that promises nothing.",
    },
    { kind: "text", name: "until", label: "Expected back", placeholder: "e.g. 7pm IST, or Monday morning" },
  ],
  retention: [
    { kind: "number", name: "auditLog", label: "Audit log (AuditLog)", min: 0, max: 3650, suffix: "days" },
    { kind: "number", name: "accessLog", label: "Sign-in and access log (AccessLog)", min: 0, max: 3650, suffix: "days" },
    { kind: "number", name: "activityLog", label: "Admin page activity (ActivityLog)", min: 0, max: 3650, suffix: "days" },
    { kind: "number", name: "revealLog", label: "Contact-detail reveals (RevealLog)", min: 0, max: 3650, suffix: "days" },
    { kind: "number", name: "exportLog", label: "CSV exports (ExportLog)", min: 0, max: 3650, suffix: "days" },
    { kind: "number", name: "lostLeads", label: "Lost and duplicate leads (Lead)", min: 0, max: 3650, suffix: "days" },
  ],
};

export type GroupSnapshot = {
  value: Draft;
  defaults: Draft;
  version: string | null;
  unreadable: boolean;
};

const COPY: Record<string, { title: string; lede: string; money?: boolean; footnote?: React.ReactNode }> = {
  cancellation: {
    title: "Cancellation and refund policy",
    money: true,
    lede: "What cancelling a class costs. These are the figures quoteCancellation prices every cancellation with — the admin dialog, the tutor dashboard and the ledger all read the same ones, so there is no second opinion about a fee.",
    footnote:
      "A tutor or operations cancellation is always free and never uses the session. That is not configurable, deliberately: a policy table that could charge a family because the tutor pulled out is a table somebody would eventually misconfigure. Changing these figures prices FUTURE cancellations only — fees already charged are not re-priced.",
  },
  businessHours: {
    title: "Business hours",
    lede: "The hours the lead response clock counts against. A lead arriving at 19:00 on Friday with a 60-minute SLA is not late at 20:00 — nobody was meant to be working.",
    footnote:
      "Per-stage SLA minutes and escalation targets live on the routing console, not here. Deadlines already stamped on existing leads are not recomputed when these hours change: a breach that already fired cannot be unfired.",
  },
  maintenance: {
    title: "Maintenance mode",
    lede: "Shows signed-in families and tutors a notice instead of their dashboard.",
    footnote:
      "It cannot lock you out of this console. /admin is a different route tree and is never gated by this switch — not because a path check excludes it, but because it is not inside the thing being gated. The public marketing pages are untouched too: they are statically generated and keep serving, which is what you want during maintenance anyway.",
  },
  retention: {
    title: "Data retention",
    lede: "How long each class of record is kept. Zero means keep forever.",
    footnote:
      "This records the policy. It does NOT delete anything — no scheduled job reads these numbers. Deleting production rows on a timer is not something to ship in the same change as the form that configures it, so what you set here is the commitment; the mechanism is separate work with its own review.",
  },
  site: {
    title: "Site",
    lede: "The identity the platform states about itself.",
    footnote:
      "Recorded only — no page reads this yet. Changing these values does not change the site, its domain or its emails.",
  },
  seo: {
    title: "SEO defaults",
    lede: "What a page falls back to when it declares nothing of its own.",
    footnote:
      "Recorded only — no page reads this yet. Page titles, descriptions and robots directives still come from each page's own metadata.",
  },
};

/** Money and operational switches first; the descriptive groups after. */
const ORDER = ["cancellation", "businessHours", "maintenance", "retention", "site", "seo"] as const;

export function SettingsForms({
  groups,
  readOnly,
}: {
  groups: Record<string, GroupSnapshot>;
  readOnly: boolean;
}) {
  return (
    <>
      {ORDER.map((group) => {
        const snapshot = groups[group];
        const copy = COPY[group];
        if (!snapshot || !copy) return null;
        return (
          <SettingsGroupForm
            key={group}
            group={group}
            title={copy.title}
            lede={copy.lede}
            money={copy.money}
            footnote={copy.footnote}
            fields={SETTINGS_FIELDS[group] ?? []}
            initial={snapshot.value}
            defaults={snapshot.defaults}
            version={snapshot.version}
            unreadable={snapshot.unreadable}
            readOnly={readOnly}
          />
        );
      })}
    </>
  );
}
