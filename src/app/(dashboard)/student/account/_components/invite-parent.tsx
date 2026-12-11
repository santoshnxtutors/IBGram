"use client";

/**
 * Account — invite a parent, and withdraw an invite (studentplan.md §S6).
 *
 * The rest of `FamilyPanel` is a server component because it has nothing to
 * type into. These two have, so they are the only part of the section that
 * ships to a browser.
 *
 * ## What the form offers, and what it does not
 *
 * One address, one checkbox. Classes, attendance and money are promoted for
 * any linked parent — §S6: *"money always, attendance always"* — so there is no
 * control for them, because a control that cannot be switched off teaches a
 * student that it can. Chat is the one thing they actually decide, so chat is
 * the one checkbox. The server action reads the same optional-scope list, so a
 * scope added there appears here without this file changing.
 *
 * Email only: `family.ts` models a phone channel for the day an SMS transport
 * exists, and there is no SMS transport in this codebase. A phone field that
 * sent nothing would be worse than none.
 */

import { useActionState } from "react";

import { InlineError, Panel, StatusDot, Toast, studentButton } from "@/components/student";
import type { ParentInviteSummary } from "@/lib/student/account-loader";

import {
  removeLinkedParent,
  revokeParentInvite,
  sendParentInvite,
  updateParentPermissions,
  type InviteResult,
} from "../actions";

const FIELD =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]";

const fieldStyle = {
  borderColor: "var(--st-line-input)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

export function InviteParentForm({ hasHousehold }: { hasHousehold: boolean }) {
  const [result, submit, pending] = useActionState<InviteResult | null, FormData>(
    (previous, formData) => sendParentInvite(previous, formData),
    null,
  );

  return (
    <>
      <form action={submit} className="flex min-w-0 flex-col gap-3">
        <label htmlFor="parent-invite-to" className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          Their email address
        </label>
        <input
          id="parent-invite-to"
          name="to"
          type="email"
          required
          autoComplete="off"
          maxLength={200}
          placeholder="parent@example.com"
          className={FIELD}
          style={fieldStyle}
        />

        <label className="flex min-h-11 items-center gap-3" style={{ color: "var(--ac-ink-2)" }}>
          <input
            name="chat"
            type="checkbox"
            className="size-5 shrink-0 rounded-[4px] border"
            style={{ borderColor: "var(--ac-line-strong)", accentColor: "var(--ac-navy-500)" }}
          />
          <span className="min-w-0">Also let them read my messages with tutors</span>
        </label>

        <p className="max-w-[58ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          They will see your timetable, whether you turned up, and your invoices either way — a parent settles the
          bill and answers for the absences. The link works once, expires in seven days, and you can withdraw it
          before it is used.
          {!hasHousehold && " Sending the first invite also starts your household, with you as its main account."}
        </p>

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} {...studentButton("primary")}>
            {pending ? "Sending…" : "Send the link"}
          </button>
        </div>
      </form>

      {result && !result.ok && <InlineError className="mt-3">{result.message}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </>
  );
}

/** How long a pending link has left, in whole days — the unit the email and
 *  the copy both use, so the two cannot appear to disagree. */
function daysLeft(expiresAt: number, now: number): string {
  const ms = expiresAt - now;
  if (ms <= 0) return "due to expire";
  const days = Math.ceil(ms / (24 * 60 * 60_000));
  return days === 1 ? "expires today or tomorrow" : `expires in ${days} days`;
}

const STATE: Record<ParentInviteSummary["state"], { tone: "ok" | "idle" | "warn"; label: string }> = {
  pending: { tone: "warn", label: "Not used yet" },
  expired: { tone: "idle", label: "Expired" },
  unreadable: { tone: "warn", label: "Dates unreadable" },
  // Neither reaches this list — the loader drops them, because an accepted
  // invite is already a member on screen and a withdrawn one is gone. Listed
  // so that the map stays total and adding a state cannot render a blank dot.
  accepted: { tone: "ok", label: "Accepted" },
  revoked: { tone: "idle", label: "Withdrawn" },
};

export function PendingInvites({ invites, now }: { invites: readonly ParentInviteSummary[]; now: number }) {
  const [result, submit, pending] = useActionState<InviteResult | null, FormData>(
    (previous, formData) => revokeParentInvite(previous, formData),
    null,
  );

  if (invites.length === 0) return null;

  return (
    <Panel className="px-4 py-1 sm:px-5">
      <ul className="divide-y divide-[var(--ac-line)]">
        <li className="py-3">
          <p className="ac-section">Invites you have sent</p>
        </li>
        {invites.map((invite) => {
          const state = STATE[invite.state];
          return (
            <li key={invite.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1">
                <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {invite.to}
                </p>
                <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  {invite.state === "pending" ? daysLeft(invite.expiresAt, now) : "This link no longer works."}
                  {invite.grants.includes("chat") && " · can read your messages with tutors"}
                </p>
              </div>
              <span className="shrink-0 text-[length:var(--ac-text-sm)]">
                <StatusDot tone={state.tone} label={state.label} />
              </span>
              {/* Only a live link is worth withdrawing. An expired one is
                  already dead, and a button that revokes nothing is a button
                  that teaches a student the wrong thing about the one above. */}
              {invite.state === "pending" && (
                <form action={submit} className="shrink-0">
                  <input type="hidden" name="inviteId" value={invite.id} />
                  <button type="submit" disabled={pending} {...studentButton("ghost")}>
                    {pending ? "Withdrawing…" : "Withdraw"}
                  </button>
                </form>
              )}
            </li>
          );
        })}
      </ul>

      {result && !result.ok && <InlineError className="mb-3">{result.message}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </Panel>
  );
}

/**
 * A linked parent's controls, for the student only: what they may see beyond
 * the always-on scopes, and removing them. Both forms carry the household and
 * the parent's ids; the actions re-check that the signer is that household's
 * student before writing anything.
 */
export function ParentControls({
  familyId,
  parentId,
  name,
  grants,
}: {
  familyId: string;
  parentId: string;
  name: string;
  grants: readonly string[];
}) {
  const [saved, save, saving] = useActionState<InviteResult | null, FormData>(
    (previous, formData) => updateParentPermissions(previous, formData),
    null,
  );
  const [removed, remove, removing] = useActionState<InviteResult | null, FormData>(
    (previous, formData) => removeLinkedParent(previous, formData),
    null,
  );
  const result = removed ?? saved;

  return (
    <details className="group mt-2 w-full min-w-0">
      <summary
        className="inline-flex min-h-11 cursor-pointer list-none items-center font-semibold"
        style={{ color: "var(--ac-navy-500)" }}
      >
        <span className="group-open:hidden">Change what {name} sees</span>
        <span className="hidden group-open:inline">Close</span>
      </summary>
      <div className="mt-2 flex min-w-0 flex-col gap-3 border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
        <form action={save} className="flex min-w-0 flex-col gap-2">
          <input type="hidden" name="familyId" value={familyId} />
          <input type="hidden" name="parentId" value={parentId} />
          <label className="flex min-h-11 items-center gap-3" style={{ color: "var(--ac-ink-2)" }}>
            <input
              name="chat"
              type="checkbox"
              defaultChecked={grants.includes("chat")}
              className="size-5 shrink-0 rounded-[4px] border"
              style={{ borderColor: "var(--ac-line-strong)", accentColor: "var(--ac-navy-500)" }}
            />
            <span className="min-w-0">Let them read my messages with tutors</span>
          </label>
          <p className="max-w-[58ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Your timetable, attendance and invoices stay shared while they are linked.
          </p>
          <div>
            <button type="submit" disabled={saving} {...studentButton("ghost")}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
        <form
          action={remove}
          onSubmit={(event) => {
            if (!window.confirm(`Remove ${name}? They will no longer see anything on your account.`)) event.preventDefault();
          }}
        >
          <input type="hidden" name="familyId" value={familyId} />
          <input type="hidden" name="parentId" value={parentId} />
          {/* A long name wraps inside the button rather than pushing past a 360px screen. */}
          <button type="submit" disabled={removing} {...studentButton("ghost", "whitespace-normal py-2 text-left")}>
            {removing ? "Removing…" : `Remove ${name} from my account`}
          </button>
        </form>
        {result && !result.ok && <InlineError>{result.message}</InlineError>}
        {result?.ok && <Toast message={result.message} tone="ok" />}
      </div>
    </details>
  );
}
