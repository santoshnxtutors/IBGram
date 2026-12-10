"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import type { ActionResult } from "../../_lib/staff-actions";

export type AlertEmailOption = {
  key: string;
  label: string;
  /** False when this person's access does not show them this alert, so an email could never go. */
  available: boolean;
};

/**
 * "Email me when…" switches for one person: which bell alerts also go to
 * their inbox. Only the alerts their access already shows them can be ticked.
 */
export function AlertEmailControls(props: {
  staffId: string;
  email: string;
  isSelf: boolean;
  options: AlertEmailOption[];
  selected: string[];
  editable: boolean;
  save: (form: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(props.selected));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);

  const changed = chosen.size !== props.selected.length || props.selected.some((key) => !chosen.has(key));

  function toggle(key: string, on: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setResult(null);
    const data = new FormData();
    data.set("staffId", props.staffId);
    for (const key of chosen) data.append("alerts", key);
    const outcome = await props.save(data);
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) router.refresh();
  }

  return (
    <section
      className="space-y-3 rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div>
        <h2 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
          Email notifications
        </h2>
        <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Tick an alert to also send it to {props.isSelf ? "your" : "their"} inbox, <strong>{props.email}</strong>, as
          well as the bell. Alerts that arrive together come in one email.
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {props.options.map((option) => (
          <label
            key={option.key}
            className="flex items-start gap-2 rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={{
              borderColor: "var(--ac-line)",
              opacity: option.available ? 1 : 0.55,
              fontSize: "var(--ac-text-sm)",
              color: "var(--ac-ink)",
            }}
          >
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={chosen.has(option.key)}
              disabled={!props.editable || !option.available || busy}
              onChange={(event) => toggle(option.key, event.target.checked)}
            />
            <span>
              <span className="font-semibold">{option.label}</span>
              {!option.available && (
                <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  {props.isSelf ? "Your" : "Their"} access does not include this alert
                </span>
              )}
            </span>
          </label>
        ))}
      </div>

      {props.editable ? (
        <button
          type="button"
          onClick={() => void save()}
          disabled={!changed || busy}
          className="h-9 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          {busy ? "Saving…" : "Save email notifications"}
        </button>
      ) : (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Changing someone else&apos;s email notifications needs the Edit people permission.
        </p>
      )}

      {result && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: result.ok ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {result.ok ? result.message : result.error}
        </p>
      )}
    </section>
  );
}
