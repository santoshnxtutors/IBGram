"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  CAPABILITY_LABELS,
  CAPABILITY_MODULES,
  LEVEL_INFO,
  REACH_LABELS,
  type Capability,
  type DataReach,
  type StaffLevelName,
  defaultReachForLevel,
  levelLabel,
  outranks,
  resolveAccess,
} from "../../_lib/capabilities";
import { addPersonAction, type ActionResult } from "../../_lib/staff-actions";
import { Field, INPUT_CLASS, INPUT_STYLE } from "../../_ui/forms";
import { ReasonDialog } from "../../_ui/ReasonDialog";

export type RoleOption = { id: string; name: string; description: string | null; capabilities: readonly Capability[] };
export type ManagerOption = { staffId: string; name: string; level: StaffLevelName };

type FormState = {
  firstName: string;
  lastName: string;
  email: string;
  username: string;
  jobTitle: string;
  password: string;
  level: StaffLevelName;
  roleId: string;
  dataReach: string;
  reportsToId: string;
};

/**
 * Add-a-person: one screen, and the access decision made explicit before
 * anything is created.
 *
 * Creating a login is an `access.manage` action, so it is reason-gated — the
 * reason is collected by the confirmation dialog and lands on the audit row.
 * Every option here is one `addPersonAction` would accept (the page filters
 * them with the same hierarchy rules); the action checks them all again.
 */
export function AddPersonForm({
  levels,
  roles,
  reaches,
  roleNote = null,
  reachNote = null,
  managers,
  fixedManager,
  suggestedPassword,
}: {
  /** The levels this person may give, most senior first. Never empty. */
  levels: readonly StaffLevelName[];
  /** The live roles they may give; null before the phase17 migration, when there are none. */
  roles: RoleOption[] | null;
  /** The record reaches they may give, widest first. */
  reaches: readonly DataReach[];
  /** Why some roles are not listed, if any are not. */
  roleNote?: string | null;
  /** Why the widest reaches are not listed, if they are not. */
  reachNote?: string | null;
  /** Active staff, to report to. */
  managers: ManagerOption[];
  /** An L2's new people always report to them: shown, not chosen. */
  fixedManager: { staffId: string; name: string } | null;
  suggestedPassword: string;
}) {
  const router = useRouter();
  const reachFor = (level: StaffLevelName): string => {
    const preferred = defaultReachForLevel(level);
    return reaches.includes(preferred) ? preferred : (reaches[0] ?? preferred);
  };
  const firstLevel: StaffLevelName = levels.includes("operator") ? "operator" : levels[levels.length - 1]!;
  const blank: FormState = {
    firstName: "",
    lastName: "",
    email: "",
    username: "",
    jobTitle: "",
    password: suggestedPassword,
    level: firstLevel,
    roleId: "",
    dataReach: reachFor(firstLevel),
    reportsToId: "",
  };
  const [form, setForm] = useState<FormState>(blank);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const set =
    (key: Exclude<keyof FormState, "level">) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((current) => ({ ...current, [key]: event.target.value }));

  function chooseLevel(event: React.ChangeEvent<HTMLSelectElement>) {
    const level = event.target.value as StaffLevelName;
    setForm((current) => ({
      ...current,
      level,
      dataReach: reachFor(level),
      // Their manager must outrank them, so a pick that no longer does is dropped.
      reportsToId: managers.some((m) => m.staffId === current.reportsToId && outranks(m.level, level))
        ? current.reportsToId
        : "",
    }));
  }

  const isOwner = form.level === "owner";
  const role = roles?.find((r) => r.id === form.roleId) ?? null;
  // Before roles exist, a person gets their level's default role (role undefined).
  const access = isOwner ? null : roles === null ? resolveAccess(form.level) : role ? resolveAccess(form.level, [], undefined, role) : null;
  const count = access?.capabilities.size ?? 0;
  const fullName = [form.firstName, form.lastName].filter(Boolean).join(" ");
  const managerOptions = managers.filter((m) => outranks(m.level, form.level));

  function validate(): string | null {
    if (!form.email.includes("@")) return "Enter a valid email address.";
    if (form.username.trim().length < 3) return "Username must be at least 3 characters.";
    if (form.password.length < 12) return "Password must be at least 12 characters.";
    if (roles && !isOwner && !form.roleId) return "Pick a role: it decides what they can do.";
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
    for (const key of ["firstName", "lastName", "email", "username", "jobTitle", "password", "level"] as const) {
      data.set(key, form[key]);
    }
    // Role and reach exist only once roles do, and a Super Admin needs neither.
    if (roles && !isOwner) {
      data.set("roleId", form.roleId);
      data.set("dataReach", form.dataReach);
    }
    // An L2's new person reports to them whatever is sent, so nothing is.
    if (!fixedManager) data.set("reportsToId", form.reportsToId);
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
    // A fresh password: the next person added must not get the one just used.
    setForm({ ...blank, password: suggestPassword() });
    router.refresh();
  }

  return (
    <>
      <form onSubmit={openConfirm} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5">
          <Fieldset legend="Who they are">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="First name">
                {(control) => (
                  <input {...control} value={form.firstName} onChange={set("firstName")} className={INPUT_CLASS} style={INPUT_STYLE} autoComplete="off" />
                )}
              </Field>
              <Field label="Last name">
                {(control) => (
                  <input {...control} value={form.lastName} onChange={set("lastName")} className={INPUT_CLASS} style={INPUT_STYLE} autoComplete="off" />
                )}
              </Field>
            </div>
            <Field label="Job title" hint="Shown on their profile and in handovers.">
              {(control) => (
                <input
                  {...control}
                  value={form.jobTitle}
                  onChange={set("jobTitle")}
                  placeholder="Admissions coordinator"
                  className={INPUT_CLASS}
                  style={INPUT_STYLE}
                  autoComplete="off"
                />
              )}
            </Field>
          </Fieldset>

          <Fieldset legend="How they sign in">
            <Field label="Email" hint="Also where their sign-in details are sent.">
              {(control) => (
                <input
                  {...control}
                  type="email"
                  required
                  value={form.email}
                  onChange={set("email")}
                  className={INPUT_CLASS}
                  style={INPUT_STYLE}
                  autoComplete="off"
                />
              )}
            </Field>
            <Field label="Username">
              {(control) => (
                <input {...control} required value={form.username} onChange={set("username")} className={INPUT_CLASS} style={INPUT_STYLE} autoComplete="off" />
              )}
            </Field>
            <Field label="First password" hint="At least 12 characters. They should change it after signing in.">
              {(control) => (
                <div className="flex gap-2">
                  <input
                    {...control}
                    required
                    value={form.password}
                    onChange={set("password")}
                    className={`${INPUT_CLASS} font-mono`}
                    style={INPUT_STYLE}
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
              )}
            </Field>
          </Fieldset>

          <Fieldset legend="Their access">
            <Field label="Level" hint={LEVEL_INFO[form.level].summary}>
              {(control) => (
                <select {...control} value={form.level} onChange={chooseLevel} className={INPUT_CLASS} style={INPUT_STYLE}>
                  {levels.map((level) => (
                    <option key={level} value={level}>
                      {levelLabel(level)}
                    </option>
                  ))}
                </select>
              )}
            </Field>

            {roles === null ? (
              <p role="note" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                Roles are not set up on this database yet. They get their level&apos;s usual access until then.
              </p>
            ) : (
              !isOwner && (
                <>
                  <Field
                    label="Role"
                    hint={
                      roles.length === 0
                        ? "There is no role you can give: each one includes access you do not hold. Ask a Super Admin."
                        : `Decides what they can do. Their level is the most it can ever give.${roleNote ? ` ${roleNote}` : ""}`
                    }
                  >
                    {(control) => (
                      <select {...control} required value={form.roleId} onChange={set("roleId")} className={INPUT_CLASS} style={INPUT_STYLE}>
                        <option value="">Pick a role</option>
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field
                    label="Record reach"
                    hint={`Whose leads and work items they see. Their territory still narrows it.${reachNote ? ` ${reachNote}` : ""}`}
                  >
                    {(control) => (
                      <select {...control} value={form.dataReach} onChange={set("dataReach")} className={INPUT_CLASS} style={INPUT_STYLE}>
                        {reaches.map((reach) => (
                          <option key={reach} value={reach}>
                            {REACH_LABELS[reach]}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </>
              )
            )}

            {fixedManager ? (
              <Field label="Reports to" hint="People you add join your team, so they report to you.">
                {(control) => (
                  <input {...control} readOnly value={`${fixedManager.name} (you)`} className={INPUT_CLASS} style={INPUT_STYLE} />
                )}
              </Field>
            ) : (
              <Field label="Reports to" hint="Only people more senior than the level you picked.">
                {(control) => (
                  <select {...control} value={form.reportsToId} onChange={set("reportsToId")} className={INPUT_CLASS} style={INPUT_STYLE}>
                    <option value="">Nobody yet</option>
                    {managerOptions.map((m) => (
                      <option key={m.staffId} value={m.staffId}>
                        {`${m.name} · ${levelLabel(m.level)}`}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
          </Fieldset>
        </div>

        <Fieldset legend="What they will be able to do">
          <Preview level={form.level} role={role} rolesReady={roles !== null} />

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
        title={`Give ${fullName || form.username || "this person"} ${levelLabel(form.level)}${role && !isOwner ? `, ${role.name}` : ""}`}
        detail={
          isOwner
            ? "They can sign in straight away with every permission, including finance and who gets access."
            : `They can sign in straight away with ${count} permission${count === 1 ? "" : "s"}.`
        }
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

/**
 * The chosen role's permissions, by module. Anything above the chosen level's
 * ceiling is struck through and named, because the role would offer it and the
 * level would quietly clip it — the person adding should see that now, not
 * after a confused phone call.
 */
function Preview({ level, role, rolesReady }: { level: StaffLevelName; role: RoleOption | null; rolesReady: boolean }) {
  const note = (text: string) => <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>{text}</p>;
  if (level === "owner") return note(`${LEVEL_INFO.owner.summary} A Super Admin needs no role.`);
  if (!rolesReady) return note(`The usual access for ${levelLabel(level)}.`);
  if (!role) return note("Pick a role to see what they will be able to do.");

  const access = resolveAccess(level, [], undefined, role);
  const { code } = LEVEL_INFO[level];
  return (
    <div className="space-y-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
      <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
        {role.name}: {access.capabilities.size} permission{access.capabilities.size === 1 ? "" : "s"}
      </p>
      {role.description && <p>{role.description}</p>}
      {CAPABILITY_MODULES.map((module) => {
        const shown = module.capabilities.filter((c) => access.capabilities.has(c) || access.clipped.has(c));
        if (shown.length === 0) return null;
        return (
          <div key={module.id}>
            <p className="ac-section">{module.label}</p>
            <ul className="mt-1 space-y-0.5">
              {shown.map((c) =>
                access.clipped.has(c) ? (
                  <li key={c}>
                    <s>{CAPABILITY_LABELS[c]}</s> — above {code}, not given
                  </li>
                ) : (
                  <li key={c}>{CAPABILITY_LABELS[c]}</li>
                ),
              )}
            </ul>
          </div>
        );
      })}
      {access.clipped.size > 0 && (
        <p>
          {access.clipped.size} of this role&apos;s permissions {access.clipped.size === 1 ? "is" : "are"} above what{" "}
          {levelLabel(level)} may hold, so {access.clipped.size === 1 ? "it does" : "they do"} not apply.
        </p>
      )}
    </div>
  );
}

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

/**
 * A readable first password, for the "New" button and after an add.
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
  // Math.random is predictable; this is a password.
  const r = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0]! % n;
  const pick = () => words[r(words.length)]!;
  const digits = String(1000 + r(9000));
  return `${pick()}-${pick()}-${digits}`;
}
