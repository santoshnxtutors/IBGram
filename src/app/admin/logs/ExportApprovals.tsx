"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { decideExportRequestAction } from "../_lib/export-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { fulfilLogExportAction } from "./_actions";

/**
 * The queue above the export log: what is waiting to leave.
 *
 * Approving releases nothing — it flips a status. The data moves only when the
 * request is claimed, once, which is a separate and separately logged step. So
 * "Approve" and "Download" are deliberately two buttons, usually pressed by two
 * different people.
 */

export type PendingExport = {
  id: string;
  surface: string;
  surfaceLabel: string;
  requestedBy: string;
  rowCount: number;
  containsPii: boolean;
  reason: string;
  status: string;
  mine: boolean;
  canDecide: boolean;
  /** Pre-formatted on the server: a client-side locale would differ and break hydration. */
  askedOn: string;
  expiresOn: string;
  /** True for a logs export, which is redeemed through this console's own action. */
  isLogExport: boolean;
};

type Intent = { id: string; approve: boolean; label: string } | null;

export function ExportApprovals({ requests }: { requests: PendingExport[] }) {
  const router = useRouter();
  const [intent, setIntent] = useState<Intent>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function decide(reason: string) {
    if (!intent) return;
    setBusy(true);
    setError(null);
    const result = await decideExportRequestAction({ id: intent.id, approve: intent.approve, reason });
    setBusy(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setIntent(null);
    setNote(`Request ${result.status}.`);
    router.refresh();
  }

  async function download(id: string) {
    setBusy(true);
    setError(null);
    setNote(null);
    const result = await fulfilLogExportAction({ id });
    setBusy(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    const blob = new Blob([`﻿${result.csv}`], { type: "text/csv;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = result.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    globalThis.setTimeout(() => URL.revokeObjectURL(href), 1000);
    setNote(`${result.rowCount} rows downloaded. The approval is spent.`);
    router.refresh();
  }

  if (requests.length === 0) {
    return (
      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        Nothing is waiting for sign-off. An export of more than the console releases on its own raises a request
        here, and an owner or a lead decides it.
      </p>
    );
  }

  return (
    <>
      <ul className="flex flex-col gap-2">
        {requests.map((request) => (
          <li
            key={request.id}
            className="flex flex-col gap-2 rounded-[var(--ac-radius-sm)] border p-3 sm:flex-row sm:items-start sm:justify-between"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <div className="min-w-0">
              <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                {request.surfaceLabel} · {request.rowCount} rows
                {request.containsPii && (
                  <span className="ml-2 font-normal" style={{ color: "var(--ac-orange-500)" }}>
                    personal data
                  </span>
                )}
              </p>
              <p className="mt-0.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {request.requestedBy} asked on {request.askedOn} · {request.status} · approval lapses{" "}
                {request.expiresOn}
              </p>
              <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                &ldquo;{request.reason}&rdquo;
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {request.canDecide && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setIntent({ id: request.id, approve: true, label: request.surfaceLabel })}
                    className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
                    /* `--ac-green-600` is a BORDER token: as text on the white
                       surface it measures 3.19:1, under AA's 4.5:1, and the
                       inline-contrast guard caught it. The approve trio used
                       everywhere else in the console — `--ac-ok` on
                       `--ac-ok-50` with the green border — passes and keeps
                       one visual language. */
                    style={{ borderColor: "var(--ac-green-600)", color: "var(--ac-ok)", background: "var(--ac-ok-50)" }}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setIntent({ id: request.id, approve: false, label: request.surfaceLabel })}
                    className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
                    style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-danger)", background: "var(--ac-surface)" }}
                  >
                    Deny
                  </button>
                </>
              )}
              {/* Only the requester can claim it; anyone else gets "Not found." */}
              {request.status === "approved" && request.isLogExport && request.mine && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => download(request.id)}
                  className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-500)", background: "var(--ac-surface)" }}
                >
                  Download once
                </button>
              )}
              {!request.canDecide && request.status === "pending" && (
                <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {request.mine ? "Waiting on someone else" : "You cannot decide this"}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>

      {note && (
        <p role="status" className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {note}
        </p>
      )}
      {error && !intent && (
        <p role="alert" className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </p>
      )}

      <ReasonDialog
        open={intent !== null}
        title={intent?.approve ? `Approve the ${intent.label} export` : `Deny the ${intent?.label ?? ""} export`}
        detail={
          intent?.approve
            ? "Approving releases nothing on its own — it lets the person who asked download the file once, within seven days. Your name and this reason go on the audit row."
            : "The request is closed and nothing is built. Say why, so the person who asked knows what to change."
        }
        confirmLabel={intent?.approve ? "Approve" : "Deny"}
        tone={intent?.approve ? "normal" : "danger"}
        error={error}
        busy={busy}
        onCancel={() => {
          setIntent(null);
          setError(null);
        }}
        onConfirm={decide}
      />
    </>
  );
}
