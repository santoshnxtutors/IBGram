"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import type { ActionResult } from "../../_lib/staff-actions";
import { ReasonDialog } from "../../_ui/ReasonDialog";

/**
 * The write half of a person's access profile.
 *
 * Every control here is an `access.manage` action, so every one of them routes
 * through the same confirmation: a typed reason, then the change. The dialog is
 * driven by a queued thunk rather than one dialog per button, so there is
 * exactly one code path from "clicked" to "audited".
 */

type Pending = {
  title: string;
  detail: string;
  confirmLabel: string;
  requireTyped?: string;
  tone: "danger" | "normal";
  run: (reason: string) => Promise<ActionResult>;
};

export type AccessControlsProps = {
  staffId: string;
  personLabel: string;
  level: string;
  levelOptions: Array<{ value: string; label: string }>;
  capabilityOptions: Array<{ value: string; label: string; fromLevel: boolean }>;
  grants: Array<{ capability: string; label: string; reason: string; expiresAt: string | null; grantedBy: string }>;
  scopes: Array<{ id: string; kind: string; refId: string; endedAt: string | null }>;
  scopeKinds: readonly string[];
  canOffboard: boolean;
  status: string;
  actions: {
    setLevel: (form: FormData) => Promise<ActionResult>;
    grant: (form: FormData) => Promise<ActionResult>;
    revoke: (form: FormData) => Promise<ActionResult>;
    addScope: (form: FormData) => Promise<ActionResult>;
    endScope: (form: FormData) => Promise<ActionResult>;
    revokeSessions: (form: FormData) => Promise<ActionResult>;
    offboard: (form: FormData) => Promise<ActionResult>;
    setPaused: (form: FormData) => Promise<ActionResult>;
    sendSignInLink: (form: FormData) => Promise<ActionResult>;
  };
};

export function AccessControls(props: AccessControlsProps) {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [level, setLevel] = useState(props.level);
  // Only what can actually be granted: not already part of their level, not
  // already a named grant. Listing all 38 with most disabled made the select
  // unusable (an owner holds every one, so nothing could be picked).
  const granted = new Set(props.grants.map((grant) => grant.capability));
  const grantable = props.capabilityOptions.filter((option) => !option.fromLevel && !granted.has(option.value));
  const [picked, setCapability] = useState(grantable[0]?.value ?? "");
  // After a grant the list shrinks; fall back to the first one still on offer.
  const capability = grantable.some((option) => option.value === picked) ? picked : (grantable[0]?.value ?? "");
  const [expiresAt, setExpiresAt] = useState("");
  const [scopeKind, setScopeKind] = useState(props.scopeKinds[0] ?? "city");
  const [scopeRef, setScopeRef] = useState("");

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
      setNotice({ ok: true, text: data.message ?? "Saved." });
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

  const activeScopes = props.scopes.filter((scope) => !scope.endedAt);

  return (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: notice.ok ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
            color: notice.ok ? "var(--ac-ok)" : "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {notice.text}
        </p>
      )}

      <Block title="Level" detail="The baseline. Everything beyond it is a named grant.">
        <div className="flex flex-wrap gap-2">
          <select value={level} onChange={(e) => setLevel(e.target.value)} className={inputClass}>
            {props.levelOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={level === props.level}
            onClick={() =>
              ask({
                title: `Change ${props.personLabel} to ${level}`,
                detail: "Their baseline capabilities change immediately. Named grants are untouched.",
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
      </Block>

      <Block
        title="Extra capabilities"
        detail="One capability at a time, each with a reason and an optional expiry. An expiry is better than a promise to remove it later."
      >
        {grantable.length === 0 ? (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Nothing to grant: their level already includes every capability.
          </p>
        ) : (
        <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <label className="min-w-0">
            <span className={labelClass}>Capability</span>
            <select
              value={capability}
              onChange={(e) => setCapability(e.target.value)}
              className={`${inputClass} w-full`}
            >
              {grantable.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0">
            <span className={labelClass}>Expires</span>
            <input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className={`${inputClass} w-full`}
            />
          </label>
          <button
            type="button"
            disabled={!capability}
            onClick={() =>
              ask({
                title: `Grant ${capability} to ${props.personLabel}`,
                detail: expiresAt
                  ? `They hold it until ${expiresAt}, then it lapses on its own.`
                  : "No expiry: it stays until someone revokes it. Consider setting a date.",
                confirmLabel: "Grant capability",
                tone: "normal",
                run: (reason) => props.actions.grant(field({ capability, expiresAt, reason })),
              })
            }
            className={primaryButton}
          >
            Grant
          </button>
        </div>
        )}

        {props.grants.length > 0 && (
          <ul className="mt-3 space-y-2">
            {props.grants.map((grant) => (
              <li
                key={grant.capability}
                className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--ac-radius-sm)] border p-3"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <span className="min-w-0">
                  <span
                    className="block font-semibold"
                    style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                  >
                    {grant.label}
                  </span>
                  <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                    {grant.reason || "No reason recorded."}
                  </span>
                  <span className="block" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    Granted by {grant.grantedBy}
                    {grant.expiresAt ? ` · expires ${grant.expiresAt}` : " · no expiry"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    ask({
                      title: `Revoke ${grant.label}`,
                      detail: `${props.personLabel} loses this capability immediately.`,
                      confirmLabel: "Revoke",
                      tone: "danger",
                      run: (reason) =>
                        props.actions.revoke(field({ capability: grant.capability, reason })),
                    })
                  }
                  className={dangerButton}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block
        title="Where they may act"
        detail="With no scope they act everywhere. Add one and they are limited to it — and to nothing at all once every scope has ended."
      >
        <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
          <label className="min-w-0">
            <span className={labelClass}>Kind</span>
            <select value={scopeKind} onChange={(e) => setScopeKind(e.target.value)} className={`${inputClass} w-full`}>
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
              className={`${inputClass} w-full`}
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
                    ? "They currently act everywhere. Adding the first scope restricts them to it."
                    : "Added alongside their existing scopes.",
                confirmLabel: "Add scope",
                tone: "normal",
                run: (reason) =>
                  props.actions.addScope(field({ kind: scopeKind, refId: scopeRef.trim(), reason })),
              })
            }
            className={primaryButton}
          >
            Add scope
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
                  {scope.endedAt && (
                    <span style={{ color: "var(--ac-ink-3)" }}> · ended {scope.endedAt}</span>
                  )}
                </span>
                {!scope.endedAt && (
                  <button
                    type="button"
                    onClick={() =>
                      ask({
                        title: `End ${scope.kind} ${scope.refId}`,
                        detail:
                          activeScopes.length === 1
                            ? "This is their last active scope. Ending it leaves them able to act on nothing — it does not restore access everywhere."
                            : "The record is kept; they simply stop acting there.",
                        confirmLabel: "End scope",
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
        title="Sign-in, pausing and offboarding"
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

          {props.status === "active" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Pause ${props.personLabel}`,
                  detail:
                    "They are signed out everywhere and cannot sign in or be routed new work until someone resumes them. Their level, grants and scopes are kept.",
                  confirmLabel: "Pause",
                  tone: "danger",
                  run: (reason) => props.actions.setPaused(field({ paused: "true", reason })),
                })
              }
              className={dangerButton}
            >
              Pause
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

          <button
            type="button"
            onClick={() =>
              ask({
                title: `Sign ${props.personLabel} out everywhere`,
                detail: "Every signed-in session ends. They can sign in again with their password.",
                confirmLabel: "Sign out all devices",
                tone: "danger",
                run: (reason) => props.actions.revokeSessions(field({ reason })),
              })
            }
            className={dangerButton}
          >
            Sign out all devices
          </button>

          {props.canOffboard && props.status !== "offboarded" && (
            <button
              type="button"
              onClick={() =>
                ask({
                  title: `Offboard ${props.personLabel}`,
                  detail:
                    "Ends every session, removes every granted capability and closes every scope. The record and its audit history are kept, not deleted.",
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

const inputClass =
  "w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const labelClass = "mb-1 block text-[length:var(--ac-text-xs)] font-semibold text-[var(--ac-ink-2)]";
const primaryButton =
  "rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40";
const dangerButton =
  "shrink-0 rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] px-3 py-2 text-[length:var(--ac-text-xs)] font-bold text-[var(--ac-danger)] hover:bg-[var(--ac-danger-50)]";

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
