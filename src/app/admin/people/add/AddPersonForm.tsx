"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { addPersonAction, type ActionResult } from "../../_lib/staff-actions";
import { ReasonDialog } from "../../_ui/ReasonDialog";

type LevelOption = { value: string; label: string; summary: string; capabilityCount: number };

/**
 * Add-a-person: one screen, three groups, and the access decision made
 * explicit before anything is created.
 *
 * Creating a login is an `access.manage` action, so it is reason-gated — the
 * reason is collected by the confirmation dialog and lands on the audit row.
 * The level picker states what each level can do, because the failure mode of
 * a role dropdown is someone choosing "lead" to avoid a second conversation.
 */
export function AddPersonForm({
  levels,
  suggestedPassword,
}: {
  levels: LevelOption[];
  suggestedPassword: string;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    username: "",
    jobTitle: "",
    level: "operator",
    password: suggestedPassword,
  });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const chosen = levels.find((level) => level.value === form.level);
  const fullName = [form.firstName, form.lastName].filter(Boolean).join(" ");

  function validate(): string | null {
    if (!form.email.includes("@")) return "Enter a valid email address.";
    if (form.username.trim().length < 3) return "Username must be at least 3 characters.";
    if (form.password.length < 12) return "Password must be at least 12 characters.";
    return null;
  }

  function openConfirm(event: React.FormEvent) {
    event.preventDefault();
    const problem = validate();
    setError(problem);
    setDone(null);
    if (!problem) setConfirming(true);
  }

  async function submit(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    for (const [key, value] of Object.entries(form)) data.set(key, value);
    data.set("reason", reason);

    let result: ActionResult;
    try {
      result = await addPersonAction(data);
    } catch {
      setError("That did not save. Try again, or check the server log.");
      setBusy(false);
      return;
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setConfirming(false);
    setDone(result.message ?? "Added.");
    setForm({
      firstName: "",
      lastName: "",
      email: "",
      username: "",
      jobTitle: "",
      level: "operator",
      password: suggestedPassword,
    });
    router.refresh();
  }

  return (
    <>
      <form onSubmit={openConfirm} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5">
          <Fieldset legend="Who they are">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="First name">
                <input value={form.firstName} onChange={set("firstName")} className={inputClass} autoComplete="off" />
              </Field>
              <Field label="Last name">
                <input value={form.lastName} onChange={set("lastName")} className={inputClass} autoComplete="off" />
              </Field>
            </div>
            <Field label="Job title" hint="Shown on their profile and in handovers.">
              <input
                value={form.jobTitle}
                onChange={set("jobTitle")}
                placeholder="Admissions coordinator"
                className={inputClass}
                autoComplete="off"
              />
            </Field>
          </Fieldset>

          <Fieldset legend="How they sign in">
            <Field label="Email" hint="Also where their sign-in details are sent.">
              <input
                type="email"
                required
                value={form.email}
                onChange={set("email")}
                className={inputClass}
                autoComplete="off"
              />
            </Field>
            <Field label="Username">
              <input required value={form.username} onChange={set("username")} className={inputClass} autoComplete="off" />
            </Field>
            <Field label="First password" hint="At least 12 characters. They should change it after signing in.">
              <div className="flex gap-2">
                <input
                  required
                  value={form.password}
                  onChange={set("password")}
                  className={`${inputClass} font-mono`}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  onClick={() => setForm((current) => ({ ...current, password: suggestPassword() }))}
                  className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
                >
                  New
                </button>
              </div>
            </Field>
          </Fieldset>
        </div>

        <Fieldset legend="What they can do">
          <Field label="Level">
            <select value={form.level} onChange={set("level")} className={inputClass}>
              {levels.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </select>
          </Field>

          {chosen && (
            <div
              className="rounded-[var(--ac-radius-sm)] border p-3"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <p
                className="font-semibold"
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}
              >
                {chosen.capabilityCount} capabilities
              </p>
              <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {chosen.summary}
              </p>
              <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Anything beyond this level is granted one capability at a time, with a reason and an
                optional expiry, from their profile.
              </p>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
              style={{
                background: "var(--ac-danger-50)",
                color: "var(--ac-danger)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              {error}
            </p>
          )}
          {done && (
            <p
              role="status"
              className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
              style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)", fontSize: "var(--ac-text-xs)" }}
            >
              {done}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-[var(--ac-radius-sm)] px-4 py-2 font-bold disabled:opacity-50"
            style={{ background: "var(--ac-navy-500)", color: "#ffffff", fontSize: "var(--ac-text-xs)" }}
          >
            {busy ? "Adding…" : "Review and add"}
          </button>
        </Fieldset>
      </form>

      <ReasonDialog
        open={confirming}
        title={`Give ${fullName || form.username || "this person"} ${chosen?.label ?? "access"}`}
        detail={`They will be able to sign in immediately with ${chosen?.capabilityCount ?? 0} capabilities.`}
        confirmLabel="Add person"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={submit}
      />
    </>
  );
}

const inputClass =
  "w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";

function Fieldset({ legend, children }: { legend: string; children: React.ReactNode }) {
  return (
    <fieldset
      className="space-y-3 rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <legend className="ac-section px-1" style={{ color: "var(--ac-ink-3)" }}>
        {legend}
      </legend>
      {children}
    </fieldset>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span
        className="mb-1 block font-semibold"
        style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
      >
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-1 block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {hint}
        </span>
      )}
    </label>
  );
}

/**
 * A readable first password, for the "New" button only.
 *
 * The INITIAL suggestion comes from the server as a prop: calling this during
 * the first client render would produce a different password than the one the
 * server put in the HTML, which is a hydration mismatch. Pressing "New" is a
 * user action long after hydration, so randomness is fine there.
 *
 * Deliberately not a random byte string: this gets read aloud or pasted into a
 * message, and an unreadable one gets replaced with "Welcome123".
 */
function suggestPassword(): string {
  const words = [
    "amber", "basalt", "cedar", "delta", "ember", "fjord", "granite", "harbour",
    "indigo", "juniper", "kelp", "lantern", "meadow", "nimbus", "onyx", "pumice",
  ];
  const pick = () => words[Math.floor(Math.random() * words.length)]!;
  const digits = String(Math.floor(Math.random() * 9000) + 1000);
  return `${pick()}-${pick()}-${digits}`;
}
