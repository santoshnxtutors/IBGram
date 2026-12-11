"use client";

import { useRef, useState } from "react";
import Link from "next/link";

import { useViewingAs } from "@/components/dashboard/ViewingAs";
import { InlineError, Spine, Timestamp, TrackMeter, tutorButton } from "@/components/tutor";
import type { RequirementState, RequirementVerdict } from "@/lib/tutor/verification-state";

/**
 * The checklist's rows and its progress band.
 *
 * `"use client"` for one reason only — replacing a rejected document without
 * leaving the page. Everything else here is presentational and would render on
 * the server just as well; it lives in this file so a requirement row and its
 * one control are read together rather than two files apart.
 *
 * NOTHING here value-imports a `server-only` module. `verification-state` is
 * pure and is imported as a TYPE regardless, which is erased.
 */

type ChipTone = "idle" | "review" | "done" | "needs";

/** The five states, in the tutor's words, with the chip and the edge that carry each. */
const STATE: Record<RequirementState, { label: string; tone: ChipTone; spine: "idle" | "active" | "attention" | "danger" | "done" }> = {
  "not-started": { label: "Not started", tone: "idle", spine: "idle" },
  submitted: { label: "Submitted", tone: "review", spine: "active" },
  "under-review": { label: "Under review", tone: "review", spine: "active" },
  verified: { label: "Verified", tone: "done", spine: "done" },
  "needs-attention": { label: "Needs attention", tone: "needs", spine: "danger" },
};

/** A soft wash with readable words on it. Orange is only ever the dot. */
const CHIP: Record<ChipTone, { background: string; color: string; dot?: string }> = {
  idle: { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" },
  review: { background: "var(--ac-navy-50)", color: "var(--ac-navy-900)" },
  done: { background: "var(--tu-money-soft)", color: "var(--tu-money)" },
  needs: { background: "var(--tu-attention-soft)", color: "var(--ac-ink)", dot: "var(--tu-attention)" },
};

function StateChip({ tone, label }: { tone: ChipTone; label: string }) {
  const { dot, ...style } = CHIP[tone];
  return (
    <span className="inline-flex min-h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold" style={style}>
      {dot && <span aria-hidden className="size-1.5 rounded-full" style={{ background: dot }} />}
      {label}
    </span>
  );
}

/** Where a requirement is actually filled in, when it is not a document. */
const DESTINATION: Record<string, { href: string; verb: string; what: string }> = {
  qualifications: { href: "/tutor/profile", verb: "Add qualifications", what: "Your degrees, certificates and examiner roles, with the years." },
  subjects: { href: "/tutor/profile", verb: "Choose subjects", what: "The subjects and levels you teach, so we can match you to requests." },
  photo: { href: "/tutor/profile", verb: "Upload a photo", what: "A clear headshot. Profiles with one are opened far more often." },
  intro: { href: "/tutor/profile", verb: "Write your introduction", what: "At least 120 characters, in your own words. This is what a parent reads first." },
  availability: { href: "/tutor/schedule", verb: "Set availability", what: "The hours you can teach, so students can book without asking." },
  "bank-details": { href: "/tutor/settings", verb: "Add bank details", what: "Encrypted when you save them, and never shown again. Needed before your first payout." },
};

const DOCUMENT_HINT: Record<string, string> = {
  "id-front": "A passport, Aadhaar or driving licence — the side with your photo.",
  "id-back": "The reverse of the same document.",
  degree: "Your highest degree certificate, or the transcript that names it.",
};

export function VerificationProgress({
  done,
  total,
  summary,
  tone,
}: {
  done: number;
  total: number;
  summary: string;
  tone: "info" | "ok" | "warn";
}) {
  return (
    <div className="tu-panel flex flex-col gap-3 px-4 py-4 md:px-6 md:py-5">
      <p className="flex items-baseline gap-2">
        <span className="tu-fig-xl" style={{ color: "var(--ac-navy-900)" }}>
          {done}/{total}
        </span>
        <span className="text-[14px] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          done
        </span>
      </p>
      <TrackMeter value={done} max={total} tone={tone} />
      <p className="max-w-[64ch] text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
        {summary}
      </p>
    </div>
  );
}

export function RequirementRow({
  item,
  documents,
}: {
  item: RequirementVerdict;
  documents: Array<{ id: string; filename: string; status: string; createdAt: Date | string }>;
}) {
  const state = STATE[item.state];
  const isDocument = item.key === "id-front" || item.key === "id-back" || item.key === "degree";
  const latest = documents[0];
  const destination = DESTINATION[item.key];
  const hint = isDocument ? DOCUMENT_HINT[item.key] : destination?.what;
  // A new-tab link to `/api` would be answered as the staff member, so it is not offered.
  const viewing = useViewingAs();

  return (
    <li className="border-b last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
      <Spine state={state.spine}>
        <div className="flex min-w-0 flex-col gap-3 px-4 py-4 md:flex-row md:items-start md:justify-between md:gap-6 md:px-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                {item.label}
              </p>
              <StateChip tone={state.tone} label={state.label} />
            </div>

            {/* The rejection reason, in the reviewer's own words. This sentence is
                the whole point of the page: a red row with nothing to read is the
                silence the phase exists to end. */}
            {item.reason ? (
              <p
                className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[14px]"
                style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
              >
                {item.reason}
              </p>
            ) : (
              hint && (
                <p className="min-w-0 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                  {hint}
                </p>
              )
            )}

            {latest && (
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                {viewing ? (
                  <span className="min-w-0 truncate">{latest.filename} (not opened while viewing as another user)</span>
                ) : (
                  <a
                    href={`/api/tutor/documents/?id=${encodeURIComponent(latest.id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 truncate underline underline-offset-2"
                    style={{ color: "var(--ac-navy-700)" }}
                  >
                    {latest.filename}
                  </a>
                )}
                <span aria-hidden>·</span>
                <span className="tu-fig">
                  <Timestamp value={latest.createdAt} />
                </span>
              </p>
            )}
          </div>

          {item.state !== "verified" && (
            <div className="flex min-w-0 shrink-0 flex-col items-start gap-2 md:max-w-[280px] md:items-end md:text-right">
              {isDocument ? (
                <DocumentControl kind={item.key} hasFile={Boolean(latest)} needsFix={item.state === "needs-attention"} />
              ) : destination ? (
                <Link href={destination.href} {...tutorButton(item.state === "needs-attention" ? "primary" : "ghost")}>
                  {destination.verb}
                </Link>
              ) : null}

              {item.awaitingReviewer && !item.reason && (
                <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                  With our team — nothing for you to do.
                </span>
              )}
            </div>
          )}
        </div>
      </Spine>
    </li>
  );
}

/**
 * Upload, or replace, one verification document.
 *
 * The endpoint is src/app/api/tutor/documents/route.ts, and this control is its
 * one caller. It keeps the file outside public/ (fixing G11 — IDs and resumes
 * were publicly served); only the admin document route serves it back, to
 * reviewers. The contract:
 *
 *     POST /api/tutor/documents/      multipart: `file`, `kind`
 *     200 { ok: true }  |  4xx or 503 { error: "<a sentence for the tutor>" }
 *
 * The server's own message is shown verbatim rather than a generic failure,
 * because the interesting failures here ("that file is 40MB", "we only take
 * JPG or PDF") are ones the tutor can act on.
 */
function DocumentControl({ kind, hasFile, needsFix }: { kind: string; hasFile: boolean; needsFix: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("kind", kind);
      const res = await fetch("/api/tutor/documents/", { method: "POST", body, credentials: "include" });
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(payload?.error ?? "We could not accept that file. Please try again.");
      // A fresh document changes the row's state, which is server-rendered.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "We could not accept that file. Please try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <span className="flex min-w-0 flex-col items-start gap-2 md:items-end">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-row-reverse">
        {/* Hidden from assistive technology on purpose: the BUTTON beside it
            is the control, and it already announces "Upload" or "Replace
            this document". An `sr-only` input stays in the accessibility
            tree, so axe counts it as a control with no name — a critical
            `label` violation on a page that must pass WCAG 2.2 AA.
            `tabIndex={-1}` goes with it, because `aria-hidden` on something
            focusable is itself a violation. */}
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          className="sr-only"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => send(event.target.files?.[0])}
        />
        <button type="button" disabled={busy} onClick={() => input.current?.click()} {...tutorButton(needsFix ? "primary" : "ghost")}>
          {busy ? "Uploading…" : hasFile ? "Replace this document" : "Upload"}
        </button>
        <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          JPG, PNG or PDF.
        </span>
      </span>
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}
