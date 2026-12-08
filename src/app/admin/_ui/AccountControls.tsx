"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  eraseAccountAction,
  forceSignOutAction,
  pauseAccountAction,
  restoreTutorAction,
  resumeAccountAction,
  softDeleteTutorAction,
  type AccountActionResult,
} from "../_lib/account-actions";
import { ReasonDialog } from "./ReasonDialog";
import { StatusDot } from "./marks";

/**
 * The control strip on a person's record: pause, sign out, delete, restore,
 * erase.
 *
 * Every time-dependent number arrives as a prop. The days left on a recovery
 * window and the date it lapses are worked out on the server against one
 * clock — a client component that computed them itself would render a
 * different number than the server did, which is the hydration bug this
 * codebase has already shipped twice.
 */

export type AccountControlsProps = {
  tutorId: string | null;
  userId: string | null;
  /** The person's name, used verbatim in every confirmation. */
  personLabel: string;
  status: "draft" | "active" | "paused" | "archived" | null;
  /** ISO string, or null when the record is live. */
  deletedAt: string | null;
  /** Whole days left to restore. 0 or less means the window has closed. */
  daysRemaining: number | null;
  /** The date the window lapses, already formatted server-side. */
  lapsedOn: string | null;
  activeSessions: number;
  canEdit: boolean;
  canManageAccess: boolean;
};

type DialogKind = "signout" | "delete" | "restore" | "erase";

type DialogConfig = {
  title: string;
  detail: string;
  confirmLabel: string;
  requireTyped?: string;
  tone: "danger" | "normal";
};

function configFor(kind: DialogKind, props: AccountControlsProps): DialogConfig {
  const who = props.personLabel;
  switch (kind) {
    case "signout":
      return {
        title: `Sign ${who} out everywhere`,
        detail:
          "Revokes every live session and refresh token, so any open tab or app is signed out on its next request. They can sign back in with their password — this does not lock the account.",
        confirmLabel: "Sign out everywhere",
        tone: "normal",
      };
    case "delete":
      return {
        title: `Delete ${who}`,
        detail: `The profile comes off the public site immediately and every session is revoked. The whole record — profile, subjects, curriculums, locations, availability, assets, reviews, reach pages and documents — is written to the audit trail, and you have 30 days to restore it, here or on Pending deletions. After that it is erased for good. The slug is freed for reuse in the meantime.`,
        confirmLabel: "Delete",
        requireTyped: "DELETE",
        tone: "danger",
      };
    case "restore":
      return {
        title: `Restore ${who}`,
        detail: `Clears the deletion and puts the original slug back. Visibility returns to exactly what it was — if the profile was paused before the delete, it comes back paused.${
          props.daysRemaining !== null ? ` ${props.daysRemaining} day${props.daysRemaining === 1 ? "" : "s"} left on the window.` : ""
        }`,
        confirmLabel: "Restore",
        tone: "normal",
      };
    case "erase":
      return {
        title: `Erase ${who} under DPDP`,
        detail:
          "There is no undo for this one. Name, email, phone, photo, bio, documents and every message they sent are overwritten in place, and their login stops working. Payment records and the audit trail are kept on purpose, so the money and the history stay explainable — but nothing in them will identify this person again.",
        confirmLabel: "Erase permanently",
        requireTyped: "ERASE",
        tone: "danger",
      };
  }
}

const BUTTON =
  "rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold disabled:opacity-40 disabled:cursor-not-allowed";

export function AccountControls(props: AccountControlsProps) {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const deleted = props.deletedAt !== null;
  const lapsed = deleted && (props.daysRemaining === null || props.daysRemaining <= 0);
  const restorable = deleted && !lapsed;

  async function send(work: () => Promise<AccountActionResult>) {
    setBusy(true);
    setError(null);
    let result: AccountActionResult;
    try {
      result = await work();
    } catch {
      // The actions do not throw, so reaching here means the request itself
      // failed — a deploy mid-click, or the browser going offline.
      setBusy(false);
      setError("The request did not reach the server. Nothing was changed. Try again.");
      return;
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDialog(null);
    setNotice(result.message);
    // The record above this strip is server-rendered, so it has to be re-fetched
    // for the new status and the new banner to appear.
    router.refresh();
  }

  async function confirm(reason: string) {
    const kind = dialog;
    if (!kind) return;
    if (kind === "signout" && props.userId) {
      await send(() => forceSignOutAction({ userId: props.userId!, reason }));
    } else if (kind === "delete" && props.tutorId) {
      await send(() => softDeleteTutorAction({ tutorId: props.tutorId!, reason }));
    } else if (kind === "restore" && props.tutorId) {
      await send(() => restoreTutorAction({ tutorId: props.tutorId!, reason }));
    } else if (kind === "erase" && props.userId) {
      await send(() => eraseAccountAction({ userId: props.userId!, reason }));
    }
  }

  function open(kind: DialogKind) {
    setError(null);
    setNotice(null);
    setDialog(kind);
  }

  const config = dialog ? configFor(dialog, props) : null;

  return (
    <section
      aria-label="Account control"
      className="rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <h2 className="font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          Account control
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {props.status && (
            <StatusDot
              tone={props.status === "active" ? "ok" : props.status === "paused" ? "warn" : "idle"}
              label={props.status}
            />
          )}
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {props.activeSessions === 0
              ? "no live sessions"
              : `${props.activeSessions} live session${props.activeSessions === 1 ? "" : "s"}`}
          </span>
        </div>
      </div>

      {deleted && (
        <p
          className="border-b px-3 py-2 font-semibold"
          style={{
            borderColor: "var(--ac-line)",
            background: lapsed ? "var(--ac-surface-2)" : "var(--ac-danger-50)",
            color: lapsed ? "var(--ac-ink-2)" : "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {lapsed
            ? `Deleted. The 30-day recovery window lapsed on ${props.lapsedOn}, so restore is closed. A delete made from this strip is then erased under DPDP by the scheduler, snapshot included.`
            : `Deleted and hidden from the public site. ${props.daysRemaining} day${
                props.daysRemaining === 1 ? "" : "s"
              } left to restore, until ${props.lapsedOn}.`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 px-3 py-3">
        {props.canEdit && props.tutorId && !deleted && (
          <button
            type="button"
            disabled={busy || props.status === null}
            onClick={() =>
              send(() =>
                props.status === "paused"
                  ? resumeAccountAction({ tutorId: props.tutorId! })
                  : pauseAccountAction({ tutorId: props.tutorId! }),
              )
            }
            className={BUTTON}
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {props.status === "paused" ? "Resume profile" : "Pause profile"}
          </button>
        )}

        {props.canManageAccess && props.userId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => open("signout")}
            className={BUTTON}
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Force sign-out
          </button>
        )}

        {props.canEdit && props.tutorId && !deleted && (
          <button
            type="button"
            disabled={busy}
            onClick={() => open("delete")}
            className={BUTTON}
            style={{
              borderColor: "var(--ac-danger)",
              background: "var(--ac-surface)",
              color: "var(--ac-danger)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Delete
          </button>
        )}

        {props.canEdit && props.tutorId && restorable && (
          <button
            type="button"
            disabled={busy}
            onClick={() => open("restore")}
            className={BUTTON}
            style={{
              borderColor: "var(--ac-navy-500)",
              background: "var(--ac-navy-50)",
              color: "var(--ac-navy-700)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Restore ({props.daysRemaining}d left)
          </button>
        )}

        {props.canManageAccess && props.userId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => open("erase")}
            className={BUTTON}
            style={{
              borderColor: "var(--ac-danger)",
              background: "var(--ac-danger-50)",
              color: "var(--ac-danger)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Erase (DPDP)
          </button>
        )}

        {!props.canEdit && !props.canManageAccess && (
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            You can see this record but not change it.
          </p>
        )}
      </div>

      {(notice || (error && !dialog)) && (
        <p
          role={error ? "alert" : "status"}
          className="border-t px-3 py-2"
          style={{
            borderColor: "var(--ac-line)",
            background: error ? "var(--ac-danger-50)" : "var(--ac-ok-50)",
            color: error ? "var(--ac-danger)" : "var(--ac-ok)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {error ?? notice}
        </p>
      )}

      {config && (
        <ReasonDialog
          open
          title={config.title}
          detail={config.detail}
          confirmLabel={config.confirmLabel}
          requireTyped={config.requireTyped}
          tone={config.tone}
          error={error}
          busy={busy}
          onCancel={() => {
            if (busy) return;
            setDialog(null);
            setError(null);
          }}
          onConfirm={confirm}
        />
      )}
    </section>
  );
}
