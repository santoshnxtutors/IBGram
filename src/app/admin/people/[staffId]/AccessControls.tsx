"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { LEVEL_INFO, type StaffLevelName } from "../../_lib/capabilities";
import type { ActionResult } from "../../_lib/staff-actions";
import { StatusDot } from "../../_ui/marks";
import { ReasonDialog } from "../../_ui/ReasonDialog";

/**
 * The write half of a person's access page.
 *
 * Every control here is an `access.manage` action, so every one of them routes
 * through the same confirmation: a typed reason, then the change. The dialog is
 * driven by a queued thunk rather than one dialog per button, so there is
 * exactly one code path from "clicked" to "audited".
 *
 * The page works out every option with the hierarchy rules the actions enforce
 * (`access-rules.ts`), so nothing is offered here that the server would refuse.
 */

type Pending = {
  title: string;
  detail: string;
  confirmLabel: string;
  requireTyped?: string;
  tone: "danger" | "normal";
  run: (reason: string) => Promise<ActionResult>;
};

type Action = (form: FormData) => Promise<ActionResult>;
type Effect = "allow" | "deny";

/** A select option. The current value stays listed, disabled when the viewer could not set it. */
export type Choice = { value: string; label: string; disabled?: boolean };

export type AccessControlsProps = {
  staffId: string;
  personLabel: string;
  status: string;
  level: { current: string; options: Choice[]; note: string | null };
  /** Null for an L0 (they hold everything) and before the phase17 migration. */
  role: {
    current: string;
    options: Array<Choice & { description: string | null }>;
    canEditRoles: boolean;
    /** Roles the viewer may not give, each with the rule's sentence, so a short list is never a mystery. */
    hidden: Array<{ label: string; reason: string }>;
  } | null;
  reach: { current: string; options: Choice[]; note: string | null } | null;
  /** Null for an L0: extra permissions and blocks do not apply to them. */
  grants: Array<{
    capability: string;
    label: string;
    effect: Effect;
    reason: string;
    expiresAt: string | null;
    expired: boolean;
    grantedBy: string;
    /** Why the viewer may not remove it, or null when they may. */
    removeRefusal: string | null;
  }> | null;
  grantGroups: Array<{ label: string; options: Array<{ value: string; label: string; effect: Effect }> }>;
  canBlock: boolean;
  /** Only ever sent to an L0 viewer. */
  finance: Array<{
    capability: string;
    label: string;
    state: string;
    action: "give" | "revoke" | "block" | null;
  }> | null;
  scopes: Array<{ id: string; kind: string; refId: string; endedAt: string | null }>;
  scopeKinds: readonly string[];
  actions: {
    setLevel: Action;
    setRole: Action;
    setReach: Action;
    grant: Action;
    revoke: Action;
    addScope: Action;
    endScope: Action;
    revokeSessions: Action;
    offboard: Action;
    setPaused: Action;
    sendSignInLink: Action;
  };
};

export function AccessControls(props: AccessControlsProps) {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [level, setLevel] = useState(props.level.current);
  const [role, setRole] = useState(props.role?.current ?? "");
  const [reach, setReach] = useState(props.reach?.current ?? "");
  const [effect, setEffect] = useState<Effect>("allow");
  const [picked, setCapability] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [scopeKind, setScopeKind] = useState(props.scopeKinds[0] ?? "city");
  const [scopeRef, setScopeRef] = useState("");

  // Give offers what they lack, Block what they hold. After a change the list
  // shrinks, so fall back to the first one still on offer.
  const groups = props.grantGroups
    .map((group) => ({ ...group, options: group.options.filter((option) => option.effect === effect) }))
    .filter((group) => group.options.length > 0);
  const offered = groups.flatMap((group) => group.options);
  const capability = offered.find((option) => option.value === picked) ?? offered[0];
  const chosenRole = props.role?.options.find((option) => option.value === role);

  function field(entries: Record<string, string>): FormData {
    const data = new FormData();
    data.set("staffId", props.staffId);
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return data;
  }

  async function confirm(reason: string) {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    try {
      const data = await pending.run(reason);
      if (!data.ok) {
        setDialogError(data.error);
        return;
      }
      setPending(null);
      setNotice(data.message ?? "Saved.");
      router.refresh();
    } catch {
      setDialogError("That did not save. Try again, or check the server log.");
    } finally {
      setBusy(false);
    }
  }

  function ask(next: Pending) {
    setNotice(null);
    setDialogError(null);
    setPending(next);
  }

  function askFinance(row: NonNullable<AccessControlsProps["finance"]>[number]) {
    if (row.action === "give") {
      ask({
        title: `Give ${row.label} to ${props.personLabel}`,
        detail: "Finance access, given by name. It applies on their next click and stays until someone removes it.",
        confirmLabel: "Give",
        tone: "normal",
        run: (reason) => props.actions.grant(field({ capability: row.capability, effect: "allow", reason })),
      });
    } else if (row.action === "revoke") {
      ask({
        title: `Remove ${row.label} from ${props.personLabel}`,
        detail: "They lose it on their next click.",
        confirmLabel: "Remove",
        tone: "danger",
        run: (reason) => props.actions.revoke(field({ capability: row.capability, reason })),
      });
    } else if (row.action === "block") {
      ask({
        title: `Remove ${row.label} from ${props.personLabel}`,
        // A role is shared by everyone holding it, so one person's page never edits it.
        detail: "It was not given by name, so this blocks it for them alone. Their role itself is unchanged.",
        confirmLabel: "Remove",
        tone: "danger",
        run: (reason) => props.actions.grant(field({ capability: row.capability, effect: "deny", reason })),
      });
    }
  }

  const activeScopes = props.scopes.filter((scope) => !scope.endedAt);

  return (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)", fontSize: "var(--ac-text-xs)" }}
        >
          {notice}
        </p>
      )}

      <Block title="Level" detail="A ceiling, never a grant: their role and extra permissions apply only up to it.">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className={labelClass}>Level</span>
            <select value={level} onChange={(e) => setLevel(e.target.value)} className={inputClass}>
              {props.level.options.map((option) => (
                <option key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={level === props.level.current}
            onClick={() =>
              ask({
                title: `Change ${props.personLabel} to ${labelOf(props.level.options, level)}`,
                detail:
                  level === "owner"
                    ? "A Super Admin holds every permission, finance included, and can manage everyone."
                    : "Their role and extra permissions are kept. Anything above the new level stops applying straight away.",
                confirmLabel: "Change level",
                tone: "danger",
                run: (reason) => props.actions.setLevel(field({ level, reason })),
              })
            }
            className={primaryButton}
          >
            Change level
          </button>
        </div>
        <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          {LEVEL_INFO[level as StaffLevelName]?.summary}
        </p>
        {props.level.note && (
          <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {props.level.note}
          </p>
        )}
      </Block>

      {props.role && (
        <Block title="Role" detail="What they do day to day. A role is shared: changing the role itself changes everyone who holds it.">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className={labelClass}>Role</span>
              <select value={role} onChange={(e) => setRole(e.target.value)} className={inputClass}>
                {props.role.options.map((option) => (
                  <option key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={role === props.role.current}
              onClick={() =>
                ask({
                  // "" (no role) is only ever their current value, so a change is always to a role.
                  title: `Give ${props.personLabel} the ${chosenRole?.label ?? ""} role`,
                  detail: "They get what this role gives, plus their extra permissions, minus their blocks, up to their level.",
                  confirmLabel: "Change role",
                  tone: "danger",
                  run: (reason) => props.actions.setRole(field({ roleId: role, reason })),
                })
              }
              className={primaryButton}
            >
              Change role
            </button>
          </div>
          <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            {chosenRole?.description || "No description."}
            {props.role.canEditRoles && role && (
              <>
                {" "}
                <Link
                  href={`/admin/system/roles/${role}`}
                  className="font-semibold underline"
                  style={{ color: "var(--ac-navy-500)" }}
                >
                  Edit this role
                </Link>
              </>
            )}
          </p>
          {props.role.hidden.length > 0 && (
            <details className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              <summary className="cursor-pointer">Not listed: {props.role.hidden.map((h) => h.label).join(", ")}</summary>
              <ul className="mt-1 space-y-1">
                {props.role.hidden.map((h) => (
                  <li key={h.label}>
                    {h.label}: {h.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Block>
      )}

      {props.reach && (
        <Block
          title="Record reach"
          detail="Whose leads and work items they see. Their territory still narrows it on top."
        >
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className={labelClass}>Record reach</span>
              <select value={reach} onChange={(e) => setReach(e.target.value)} className={inputClass}>
                {props.reach.options.map((option) => (
                  <option key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={reach === props.reach.current}
              onClick={() =>
                ask({
                  title: `Set ${props.personLabel}'s record reach`,
                  detail: `${labelOf(props.reach?.options ?? [], reach)}. Applies to leads and work items on their next click.`,
                  confirmLabel: "Change reach",
                  tone: "danger",
                  run: (reason) => props.actions.setReach(field({ dataReach: reach, reason })),
                })
              }
              className={primaryButton}
            >
              Change reach
            </button>
          </div>
          {props.reach.note && (
            <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {props.reach.note}
            </p>
          )}
        </Block>
      )}

      {props.grants === null ? (
        <p className="rounded-[var(--ac-radius)] border p-4" style={noteStyle}>
          A Super Admin holds every permission, so a role, record reach, extra permissions and blocks do not apply.
          Set a lower level first to give them a role.
        </p>
      ) : (
        <Block
          title="Extra permissions and blocks"
          detail="One permission at a time, each with a reason. A block wins over their role. An end date beats a promise to remove it later."
        >
          <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
            {props.canBlock && (
              <label className="min-w-0">
                <span className={labelClass}>Give or block</span>
                <select value={effect} onChange={(e) => setEffect(e.target.value as Effect)} className={inputClass}>
                  <option value="allow">Give</option>
                  <option value="deny">Block</option>
                </select>
              </label>
            )}
            {capability ? (
              <>
                <label className="min-w-0">
                  <span className={labelClass}>Permission</span>
                  <select value={capability.value} onChange={(e) => setCapability(e.target.value)} className={inputClass}>
                    {groups.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <label className="min-w-0">
                  <span className={labelClass}>Until (optional)</span>
                  <input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className={inputClass}
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    ask({
                      title:
                        effect === "deny"
                          ? `Block ${capability.label} for ${props.personLabel}`
                          : `Give ${capability.label} to ${props.personLabel}`,
                      detail: `${
                        effect === "deny" ? "They lose it straight away, whatever their role gives. " : ""
                      }${
                        expiresAt
                          ? `Until ${expiresAt}, then it lapses on its own.`
                          : "No end date: it stays until someone removes it."
                      }`,
                      confirmLabel: effect === "deny" ? "Block" : "Give",
                      tone: effect === "deny" ? "danger" : "normal",
                      run: (reason) =>
                        props.actions.grant(field({ capability: capability.value, effect, expiresAt, reason })),
                    })
                  }
                  className={primaryButton}
                >
                  {effect === "deny" ? "Block" : "Give"}
                </button>
              </>
            ) : (
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                {effect === "deny"
                  ? "Nothing to block: everything they hold is already listed below."
                  : "Nothing more you can give: they hold it already, their level cannot hold it, or you do not hold it yourself."}
              </p>
            )}
          </div>

          {props.grants.length === 0 ? (
            <p className="mt-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              No extra permissions or blocks.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {props.grants.map((grant) => (
                <li
                  key={grant.capability}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--ac-radius-sm)] border p-3"
                  style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                >
                  <span className="min-w-0">
                    <span
                      className="flex flex-wrap items-baseline gap-2 font-semibold"
                      style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                    >
                      {grant.label}
                      <StatusDot
                        tone={grant.effect === "deny" ? "danger" : "info"}
                        label={grant.effect === "deny" ? "Blocked" : "Given"}
                      />
                    </span>
                    <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                      {grant.reason || "No reason recorded."}
                    </span>
                    <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      By {grant.grantedBy}
                      {grant.expired
                        ? ` · ended ${grant.expiresAt}`
                        : grant.expiresAt
                          ? ` · until ${grant.expiresAt}`
                          : " · no end date"}
                    </span>
                  </span>
                  {grant.removeRefusal ? (
                    <span className="max-w-56" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      {grant.removeRefusal}
                    </span>
                  ) : (
                    <button
                      type="button"
                      aria-label={`Remove ${grant.label}`}
                      onClick={() =>
                        ask({
                          title:
                            grant.effect === "deny"
                              ? `Lift the block on ${grant.label}`
                              : `Remove ${grant.label} from ${props.personLabel}`,
                          detail:
                            grant.effect === "deny"
                              ? "Whatever their role gives for this applies again."
                              : `${props.personLabel} loses it straight away, unless their role also gives it.`,
                          confirmLabel: "Remove",
                          tone: "danger",
                          run: (reason) => props.actions.revoke(field({ capability: grant.capability, reason })),
                        })
                      }
                      className={dangerButton}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Block>
      )}

      {props.finance && (
        <Block title="Finance access" detail="Only a Super Admin (L0) can give these. Nobody else is shown this section.">
          <ul className="space-y-2">
            {props.finance.map((row) => (
              <li
                key={row.capability}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border px-3 py-2"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <span className="min-w-0">
                  <span className="block font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                    {row.label}
                  </span>
                  <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    {row.state}
                  </span>
                </span>
                {row.action && (
                  <button
                    type="button"
                    aria-label={`${row.action === "give" ? "Give" : "Remove"} ${row.label}`}
                    onClick={() => askFinance(row)}
                    className={row.action === "give" ? primaryButton : dangerButton}
                  >
                    {row.action === "give" ? "Give" : "Remove"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Block>
      )}

      <Block
        title="Territory"
        detail="With no territory they act everywhere. Add one and they are limited to it, and to nothing at all once every one has ended."
      >
        <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
          <label className="min-w-0">
            <span className={labelClass}>Kind</span>
            <select value={scopeKind} onChange={(e) => setScopeKind(e.target.value)} className={inputClass}>
              {props.scopeKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0">
            <span className={labelClass}>Which one</span>
            <input
              value={scopeRef}
              onChange={(e) => setScopeRef(e.target.value)}
              placeholder="gurgaon"
              className={inputClass}
            />
          </label>
          <button
            type="button"
            disabled={!scopeRef.trim()}
            onClick={() =>
              ask({
                title: `Limit ${props.personLabel} to ${scopeKind} ${scopeRef}`,
                detail:
                  activeScopes.length === 0
                    ? "They currently act everywhere. Adding the first territory restricts them to it."
                    : "Added alongside their existing territory.",
                confirmLabel: "Add territory",
                tone: "normal",
                run: (reason) => props.actions.addScope(field({ kind: scopeKind, refId: scopeRef.trim(), reason })),
              })
            }
            className={primaryButton}
          >
            Add territory
          </button>
        </div>

        {props.scopes.length > 0 && (
          <ul className="mt-3 space-y-2">
            {props.scopes.map((scope) => (
              <li
                key={scope.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border p-3"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                  {scope.kind}: <strong>{scope.refId}</strong>
                  {scope.endedAt && <span style={{ color: "var(--ac-ink-3)" }}> · ended {scope.endedAt}</span>}
                </span>
                {!scope.endedAt && (
                  <button
                    type="button"
                    aria-label={`End ${scope.kind} ${scope.refId}`}
                    onClick={() =>
                      ask({
                        title: `End ${scope.kind} ${scope.refId}`,
                        detail:
                          activeScopes.length === 1
                            ? "This is their last active territory. Ending it leaves them able to act on nothing; it does not restore access everywhere."
                            : "The record is kept; they simply stop acting there.",
                        confirmLabel: "End territory",
                        tone: "danger",
                        run: (reason) => props.actions.endScope(field({ scopeId: scope.id, reason })),
                      })
                    }
                    className={dangerButton}
                  >
                    End
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block
        title="Sign-in and danger zone"
        detail="Send a link to set a new password, pause someone while they are away, or end access when they leave or lose a device."
      >
        <div className="flex flex-wrap gap-2">
          {props.status === "active" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Email ${props.personLabel} a sign-in link`,
                  detail:
                    "They get a link to set a new console password. It works once, for 24 hours, and their current password keeps working until they use it. Setting a password signs them out everywhere.",
                  confirmLabel: "Send link",
                  tone: "normal",
                  run: (reason) => props.actions.sendSignInLink(field({ reason })),
                })
              }
              className={primaryButton}
            >
              Email a sign-in link
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              ask({
                title: `Sign ${props.personLabel} out everywhere`,
                detail: "Every signed-in session ends. They can sign in again with their password.",
                confirmLabel: "Sign out everywhere",
                tone: "danger",
                run: (reason) => props.actions.revokeSessions(field({ reason })),
              })
            }
            className={dangerButton}
          >
            Sign out everywhere
          </button>

          {props.status === "active" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Pause ${props.personLabel}`,
                  detail:
                    "They are signed out everywhere now and cannot sign in or be routed new work until someone resumes them. Their level, role, permissions and territory are kept.",
                  confirmLabel: "Pause and sign out",
                  tone: "danger",
                  run: (reason) => props.actions.setPaused(field({ paused: "true", reason })),
                })
              }
              className={dangerButton}
            >
              Pause and sign out now
            </button>
          )}

          {props.status === "paused" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Resume ${props.personLabel}`,
                  detail: "They can sign in again with their password, and routing includes them again.",
                  confirmLabel: "Resume",
                  tone: "normal",
                  run: (reason) => props.actions.setPaused(field({ paused: "false", reason })),
                })
              }
              className={primaryButton}
            >
              Resume
            </button>
          )}

          {props.status !== "offboarded" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Offboard ${props.personLabel}`,
                  detail:
                    "Ends every session, removes every extra permission and block, and closes every territory. The record and its audit history are kept, not deleted.",
                  confirmLabel: "Offboard",
                  requireTyped: "OFFBOARD",
                  tone: "danger",
                  run: (reason) => props.actions.offboard(field({ reason })),
                })
              }
              className={dangerButton}
            >
              Offboard
            </button>
          )}
        </div>
      </Block>

      <ReasonDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        detail={pending?.detail}
        confirmLabel={pending?.confirmLabel ?? "Confirm"}
        requireTyped={pending?.requireTyped}
        tone={pending?.tone ?? "danger"}
        error={dialogError}
        busy={busy}
        onCancel={() => {
          setPending(null);
          setDialogError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}

function labelOf(options: Choice[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

const inputClass =
  "w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const labelClass = "mb-1 block text-[length:var(--ac-text-xs)] font-semibold text-[var(--ac-ink-2)]";
const primaryButton =
  "shrink-0 rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40";
const dangerButton =
  "shrink-0 rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] px-3 py-2 text-[length:var(--ac-text-xs)] font-bold text-[var(--ac-danger)] hover:bg-[var(--ac-danger-50)]";
const noteStyle = {
  borderColor: "var(--ac-line)",
  background: "var(--ac-surface)",
  fontSize: "var(--ac-text-sm)",
  color: "var(--ac-ink-2)",
} as const;

function Block({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <h2 className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
        {title}
      </h2>
      <p className="mt-0.5 mb-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {detail}
      </p>
      {children}
    </section>
  );
}
