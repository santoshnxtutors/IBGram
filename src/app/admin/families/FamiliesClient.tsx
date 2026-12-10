"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  addFamilyMemberAction,
  createFamilyAction,
  inviteParentAction,
  recordConsentAction,
  removeFamilyMemberAction,
  revokeConsentAction,
  setParentPermissionsAction,
  setPrimaryContactAction,
  type FamilyActionResult,
} from "../_lib/family-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * The interactive half of the families screen.
 *
 * The read-only table is server-rendered by `page.tsx`; everything that changes
 * something lives here. Four things are deliberate:
 *
 *   1. **Nothing is computed from the clock.** The current roster, the former
 *      members and who pays all arrive as props, already split on the server.
 *      A `new Date()` in this render would make the server and client markup
 *      disagree for any membership that ended within a tick of the request.
 *   2. **The vocabulary arrives as props too.** `_lib/families.ts` opens with
 *      `import "server-only"`, so the role and consent lists cannot be imported
 *      here; the server passes them down rather than this file keeping a second
 *      copy that drifts from the one the server validates against.
 *   3. **Removing a member, withdrawing consent and switching a parent's chat
 *      go through ReasonDialog.** Each is refused server-side without a reason
 *      of at least 8 characters, and the reason is written onto the audit row —
 *      so the dialog enforces the same floor rather than letting somebody meet
 *      a 422 they cannot read.
 *   4. **Native `<details>` for every disclosure.** Same as the ledger toolbar:
 *      keyboard accessible, closes on Escape, and no state to drift.
 */

type Option = { value: string; label: string };

type MemberProp = {
  id: string;
  userId: string;
  role: string;
  isPrimary: boolean;
  joinedAt: Date | string;
  leftAt: Date | string | null;
  label: string;
  email: string | null;
  accountStatus: string | null;
  /** The optional scopes a parent's grant holds; absent or null when not read. */
  grants?: string[] | null;
};

/** `role` is free text; the server reads "Parent" from an import as a parent. */
const roleKey = (role: string) => role.trim().toLowerCase();

/** A parent's or guardian's chat with tutors, or null for anyone else and for a grant that was not read. */
function chatOf(member: MemberProp): boolean | null {
  const role = roleKey(member.role);
  if ((role !== "parent" && role !== "guardian") || !Array.isArray(member.grants)) return null;
  return member.grants.includes("chat");
}

type FamilyProp = {
  id: string;
  name: string;
  notes: string | null;
  current: MemberProp[];
  former: MemberProp[];
  payer: MemberProp | null;
  primaryOutOfSync: boolean;
};

type ConsentProp = {
  id: string;
  kind: string;
  label: string;
  granted: boolean;
  statement: string;
  createdAt: Date | string;
  revokedAt: Date | string | null;
  /** Whose record it is on: "for <subject>". */
  subject: string;
  /** Who put it on record; null when nobody is. Never the subject's name by default. */
  grantedBy: string | null;
};

/* -------------------------------------------------------------------------- */
/* Shared pieces                                                              */
/* -------------------------------------------------------------------------- */

const FIELD_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span
        className="mb-1 block font-semibold"
        style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
      >
        {label}
      </span>
      {children}
    </label>
  );
}

function Primary({
  children,
  disabled,
  onClick,
  type = "button",
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="h-9 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
      style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
    >
      {children}
    </button>
  );
}

function Quiet({
  children,
  disabled,
  onClick,
  tone = "normal",
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  tone?: "normal" | "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
      style={{
        borderColor: tone === "danger" ? "var(--ac-danger)" : "var(--ac-line-strong)",
        color: tone === "danger" ? "var(--ac-danger)" : "var(--ac-navy-500)",
        background: "var(--ac-surface)",
      }}
    >
      {children}
    </button>
  );
}

function Message({ result }: { result: FamilyActionResult | null }) {
  if (!result) return null;
  const ok = result.ok;
  return (
    <p
      role="status"
      className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
      style={{
        background: ok ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
        color: ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {ok ? result.message : result.error}
    </p>
  );
}

function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line)" }}>
      <summary
        className="cursor-pointer list-none px-3 py-2 font-semibold"
        style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}
      >
        {summary}
      </summary>
      <div className="space-y-3 border-t px-3 py-3" style={{ borderColor: "var(--ac-line)" }}>
        {children}
      </div>
    </details>
  );
}

/** A date formatted without reading the clock — no relative "3d ago" here. */
const DATE_FORMAT = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: "Asia/Kolkata",
});

function when(value: Date | string | null): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : DATE_FORMAT.format(date);
}

/* -------------------------------------------------------------------------- */
/* New family                                                                 */
/* -------------------------------------------------------------------------- */

export function NewFamilyButton() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FamilyActionResult | null>(null);

  async function submit() {
    setBusy(true);
    const outcome = await createFamilyAction({ name, notes });
    setBusy(false);
    setResult(outcome);
    if (outcome.ok) {
      setName("");
      setNotes("");
      router.refresh();
    }
  }

  return (
    <details className="relative">
      <summary
        className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-[var(--ac-radius-sm)] px-3 font-bold"
        style={{
          background: "var(--ac-navy-500)",
          color: "var(--ac-ink-on-fill)",
          fontSize: "var(--ac-text-sm)",
        }}
      >
        New family
      </summary>
      <div
        // Downward and right-aligned: this sits in the page header, so an
        // upward menu would open off the top of the viewport.
        className="absolute right-0 top-full z-40 mt-1 w-80 space-y-3 rounded-[var(--ac-radius-sm)] border p-3"
        style={{
          background: "var(--ac-surface)",
          borderColor: "var(--ac-line-strong)",
          boxShadow: "var(--ac-shadow-overlay)",
        }}
      >
        <Field label="Family name">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Menon household"
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={FIELD_STYLE}
          />
        </Field>
        <Field label="Notes (optional)">
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={2}
            placeholder="Two children, both IB DP. Mother pays."
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={FIELD_STYLE}
          />
        </Field>
        <Primary onClick={submit} disabled={busy || name.trim().length < 2}>
          {busy ? "Creating…" : "Create family"}
        </Primary>
        <Message result={result} />
      </div>
    </details>
  );
}

/* -------------------------------------------------------------------------- */
/* One family                                                                 */
/* -------------------------------------------------------------------------- */

export function FamilyDetail({
  family,
  consents,
  mayManage,
  closeHref,
  roleOptions,
  consentOptions,
}: {
  family: FamilyProp;
  consents: ConsentProp[];
  mayManage: boolean;
  closeHref: string;
  roleOptions: Option[];
  consentOptions: Option[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FamilyActionResult | null>(null);
  /** What the reason dialog is about to do, or null when it is closed. */
  const [confirming, setConfirming] = useState<
    | { kind: "remove"; memberId: string; label: string }
    | { kind: "revoke"; consentId: string; label: string }
    /** `on`: what the parent's chat is about to become. */
    | { kind: "chat"; memberId: string; label: string; on: boolean }
    | null
  >(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const roleName = (role: string) => roleOptions.find((option) => option.value === roleKey(role))?.label ?? role;
  /** A parent's chat is one setting for the household, so the dialog names who it covers. */
  const students = family.current.filter((member) => roleKey(member.role) === "student").map((member) => member.label);

  async function act(work: () => Promise<FamilyActionResult>) {
    setBusy(true);
    const outcome = await work();
    setBusy(false);
    setResult(outcome);
    if (outcome.ok) router.refresh();
    return outcome;
  }

  async function confirmed(reason: string) {
    if (!confirming) return;
    setDialogError(null);
    const outcome = await act(async () =>
      confirming.kind === "remove"
        ? removeFamilyMemberAction({ familyId: family.id, memberId: confirming.memberId, reason })
        : confirming.kind === "chat"
          ? setParentPermissionsAction({
              familyId: family.id,
              memberId: confirming.memberId,
              permissions: { chat: confirming.on },
              reason,
            })
          : revokeConsentAction({ consentId: confirming.consentId, reason }),
    );
    // Kept open on failure so the typed reason is not lost along with the
    // explanation of why it was refused.
    if (outcome.ok) setConfirming(null);
    else setDialogError(outcome.error);
  }

  return (
    <div
      className="rounded-[var(--ac-radius)] border"
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <div className="min-w-0">
          <p className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
            {family.name}
          </p>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {family.payer
              ? `${family.payer.label} pays for this family`
              : "No primary contact — nobody can see or pay for the whole family"}
          </p>
        </div>
        <Link
          href={closeHref}
          className="text-[length:var(--ac-text-xs)] font-semibold"
          style={{ color: "var(--ac-navy-500)" }}
        >
          Close
        </Link>
      </div>

      <div className="space-y-4 p-4">
        {family.primaryOutOfSync && (
          <p
            role="alert"
            className="rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
          >
            The stored primary contact disagrees with the member flags. Set the primary contact again to
            put them back in step.
          </p>
        )}

        {family.notes && (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>{family.notes}</p>
        )}

        {/* ---------------- current roster ---------------- */}
        <div>
          <h3 className="ac-section mb-2">In the family now</h3>
          {family.current.length === 0 ? (
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-3)" }}>
              Nobody is in this family. Add a parent, then the children.
            </p>
          ) : (
            <ul className="overflow-hidden rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line)" }}>
              {family.current.map((member) => (
                <li
                  key={member.id}
                  className="flex flex-wrap items-center gap-3 border-t px-3 py-2 first:border-t-0"
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                      {member.label}
                      {member.isPrimary && (
                        <span
                          className="ml-2 rounded-[var(--ac-radius-sm)] px-1.5 py-0.5 text-[length:var(--ac-text-xs)] font-bold"
                          style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }}
                        >
                          Pays
                        </span>
                      )}
                    </p>
                    <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      {roleName(member.role)} · joined {when(member.joinedAt)}
                      {member.accountStatus === "invited" && " · invited, not signed in yet"}
                      {chatOf(member) !== null && ` · chat with tutors ${chatOf(member) ? "on" : "off"}`}
                    </p>
                  </div>
                  {mayManage && (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {chatOf(member) !== null && (
                        <Quiet
                          disabled={busy}
                          onClick={() => {
                            setDialogError(null);
                            setConfirming({ kind: "chat", memberId: member.id, label: member.label, on: !chatOf(member) });
                          }}
                        >
                          {`Turn chat ${chatOf(member) ? "off" : "on"} for every student in this family`}
                        </Quiet>
                      )}
                      {!member.isPrimary && (
                        <Quiet
                          disabled={busy}
                          onClick={() =>
                            act(async () =>
                              setPrimaryContactAction({ familyId: family.id, memberId: member.id }),
                            )
                          }
                        >
                          Make primary
                        </Quiet>
                      )}
                      <Quiet
                        tone="danger"
                        disabled={busy}
                        onClick={() => {
                          setDialogError(null);
                          setConfirming({ kind: "remove", memberId: member.id, label: member.label });
                        }}
                      >
                        Remove
                      </Quiet>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* ---------------- history ---------------- */}
        {family.former.length > 0 && (
          <Disclosure summary={`${family.former.length} former member${family.former.length === 1 ? "" : "s"}`}>
            <ul className="space-y-1">
              {family.former.map((member) => (
                <li key={member.id} style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                  {member.label} — {roleName(member.role)}, {when(member.joinedAt)} to {when(member.leftAt)}
                </li>
              ))}
            </ul>
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              These rows are kept on purpose: a payment made while somebody was in the family has to
              stay explainable years later.
            </p>
          </Disclosure>
        )}

        {/* ---------------- add / invite ---------------- */}
        {mayManage && (
          <div className="grid gap-3 md:grid-cols-2">
            <AddMemberForm familyId={family.id} roleOptions={roleOptions} busy={busy} onRun={act} />
            <InviteParentForm familyId={family.id} busy={busy} onRun={act} />
          </div>
        )}

        {/* ---------------- consent ---------------- */}
        <div>
          <h3 className="ac-section mb-2">Consent</h3>
          {consents.length === 0 ? (
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-3)" }}>
              Nothing recorded yet.
            </p>
          ) : (
            <ul className="overflow-hidden rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line)" }}>
              {consents.map((consent) => (
                <li
                  key={consent.id}
                  className="flex flex-wrap items-start gap-3 border-t px-3 py-2 first:border-t-0"
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  <div className="min-w-0 flex-1">
                    <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                      {/* The grantor, never the subject: a linked parent's grant
                          is written on the child's record. */}
                      {consent.label} — {consent.granted ? "given" : "refused"}{" "}
                      {consent.grantedBy ? `by ${consent.grantedBy}` : "(grantor not recorded)"}, for {consent.subject}
                      {consent.revokedAt && (
                        <span className="ml-2 font-semibold" style={{ color: "var(--ac-danger)" }}>
                          withdrawn {when(consent.revokedAt)}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                      &ldquo;{consent.statement}&rdquo;
                    </p>
                    <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      Recorded {when(consent.createdAt)}
                    </p>
                  </div>
                  {/* Only a GIVEN, not-yet-withdrawn consent can be withdrawn.
                      A refusal has nothing to take back, and the server refuses
                      it — so the button must not be here either. */}
                  {mayManage && consent.granted && !consent.revokedAt && (
                    <Quiet
                      tone="danger"
                      disabled={busy}
                      onClick={() => {
                        setDialogError(null);
                        setConfirming({ kind: "revoke", consentId: consent.id, label: consent.label });
                      }}
                    >
                      Withdraw
                    </Quiet>
                  )}
                </li>
              ))}
            </ul>
          )}

          {mayManage && (
            <div className="mt-3">
              <RecordConsentForm
                familyId={family.id}
                members={family.current}
                consentOptions={consentOptions}
                busy={busy}
                onRun={act}
              />
            </div>
          )}
        </div>

        <Message result={result} />
      </div>

      <ReasonDialog
        open={confirming !== null}
        title={
          confirming?.kind === "chat"
            ? `Turn chat with tutors ${confirming.on ? "on" : "off"} for ${confirming.label}`
            : confirming?.kind === "remove"
              ? `Remove ${confirming.label} from ${family.name}`
              : `Withdraw ${confirming?.label ?? "consent"}`
        }
        detail={
          confirming?.kind === "chat"
            ? `This one setting covers every student in ${family.name}${
                students.length > 0 ? ` (${students.join(", ")})` : ""
              }. ${
                // The grant opens both: each student's threads with tutors on
                // the parent portal (src/lib/parent/portal.ts), and the
                // parent's own threads with those tutors (parent-threads.ts).
                confirming.on
                  ? `With it on, ${confirming.label} can read the messages each of them exchanges with their tutors, and write to those tutors.`
                  : `With it off, ${confirming.label} can no longer read their messages with tutors or write to those tutors.`
              }`
            : confirming?.kind === "remove"
              ? "The membership is dated today rather than deleted, so past payments and demos still make sense. If they were the primary contact, the family will have no payer until you set one."
              : "The record is kept and dated today. Withdrawing does not erase the fact that consent was once given."
        }
        confirmLabel={
          confirming?.kind === "chat"
            ? `Turn chat ${confirming.on ? "on" : "off"}`
            : confirming?.kind === "remove"
              ? "Remove from family"
              : "Withdraw consent"
        }
        tone={confirming?.kind === "chat" ? "normal" : "danger"}
        onCancel={() => {
          setConfirming(null);
          setDialogError(null);
        }}
        onConfirm={confirmed}
        busy={busy}
        error={dialogError}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Forms                                                                      */
/* -------------------------------------------------------------------------- */

type Runner = (work: () => Promise<FamilyActionResult>) => Promise<FamilyActionResult>;

function AddMemberForm({
  familyId,
  roleOptions,
  busy,
  onRun,
}: {
  familyId: string;
  roleOptions: Option[];
  busy: boolean;
  onRun: Runner;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("student");
  const [makePrimary, setMakePrimary] = useState(false);

  return (
    <Disclosure summary="Add somebody who already has an account">
      <Field label="Their email address">
        <input
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          type="email"
          autoComplete="off"
          placeholder="priya@example.com"
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        />
      </Field>
      <Field label="Role in the family">
        <select
          value={role}
          onChange={(event) => setRole(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        >
          {roleOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
        <input
          type="checkbox"
          checked={makePrimary}
          onChange={(event) => setMakePrimary(event.target.checked)}
        />
        Make them the primary contact (this demotes whoever holds it)
      </label>
      <Primary
        disabled={busy || email.trim().length === 0}
        onClick={async () => {
          const outcome = await onRun(async () =>
            addFamilyMemberAction({ familyId, email, role, makePrimary }),
          );
          if (outcome.ok) {
            setEmail("");
            setMakePrimary(false);
          }
        }}
      >
        Add to family
      </Primary>
    </Disclosure>
  );
}

function InviteParentForm({
  familyId,
  busy,
  onRun,
}: {
  familyId: string;
  busy: boolean;
  onRun: Runner;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [makePrimary, setMakePrimary] = useState(true);

  return (
    <Disclosure summary="Invite a parent who has no account yet">
      <Field label="Their full name">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Priya Menon"
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        />
      </Field>
      <Field label="Their email address">
        <input
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          type="email"
          autoComplete="off"
          placeholder="priya@example.com"
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        />
      </Field>
      <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
        <input
          type="checkbox"
          checked={makePrimary}
          onChange={(event) => setMakePrimary(event.target.checked)}
        />
        Make them the primary contact
      </label>
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Creates an invited account and emails them a temporary password. If that address already has an
        account it is linked to this family instead.
      </p>
      <Primary
        disabled={busy || name.trim().length < 2 || email.trim().length === 0}
        onClick={async () => {
          const outcome = await onRun(async () =>
            inviteParentAction({ familyId, name, email, makePrimary }),
          );
          if (outcome.ok) {
            setName("");
            setEmail("");
          }
        }}
      >
        Send invite
      </Primary>
    </Disclosure>
  );
}

function RecordConsentForm({
  familyId,
  members,
  consentOptions,
  busy,
  onRun,
}: {
  familyId: string;
  members: MemberProp[];
  consentOptions: Option[];
  busy: boolean;
  onRun: Runner;
}) {
  const [kind, setKind] = useState(consentOptions[0]?.value ?? "");
  const [statement, setStatement] = useState("");
  const [granted, setGranted] = useState(true);
  /** "" means the whole family rather than one person. */
  const [subject, setSubject] = useState("");
  // Checkout reads a parent's agreement only from the student's own record, so
  // that kind is recorded for one student; the server refuses anything else.
  const forStudent = kind === "parent-for-minor";
  const choices = forStudent ? members.filter((member) => roleKey(member.role) === "student") : members;
  /** A person picked under the other kind who is not a choice here reads as nobody. */
  const picked = choices.some((member) => member.userId === subject) ? subject : "";

  return (
    <Disclosure summary="Record a consent">
      <Field label="What was consented to">
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        >
          {consentOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label={forStudent ? "Which student it is for" : "Who consented"}>
        <select
          value={picked}
          onChange={(event) => setSubject(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        >
          <option value="">{forStudent ? "Pick the student" : "The family as a whole"}</option>
          {choices.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.label}
            </option>
          ))}
        </select>
      </Field>
      {forStudent && (
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {choices.length > 0
            ? "Checkout reads a parent's agreement only from the student's own record, so record it for the student it covers, not for the family or a parent."
            : "Nobody in this family is a student yet. Add the student first: checkout reads a parent's agreement only from the student's own record."}
        </p>
      )}
      <Field label="The exact wording they agreed to">
        <textarea
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
          rows={3}
          placeholder="I agree that IB Gram may record my child's online classes and keep the recording for 90 days."
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={FIELD_STYLE}
        />
      </Field>
      <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
        <input type="checkbox" checked={granted} onChange={(event) => setGranted(event.target.checked)} />
        They agreed. Untick to record a refusal.
      </label>
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Paste the wording verbatim. Consent to text nobody kept is not consent you can demonstrate
        later. No IP address is stored, because the only one available is yours.
      </p>
      <Primary
        disabled={busy || statement.trim().length < 12 || !kind || (forStudent && !picked)}
        onClick={async () => {
          const outcome = await onRun(async () =>
            recordConsentAction({
              kind,
              statement,
              granted,
              familyId,
              // Both are sent when a person is named: the record belongs to the
              // person AND is part of this household's file.
              userId: picked || undefined,
            }),
          );
          if (outcome.ok) setStatement("");
        }}
      >
        Record consent
      </Primary>
    </Disclosure>
  );
}
