"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { decideVerificationAction, type DecisionResult } from "../_lib/verification-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { Ref, StatusDot, Timestamp, type DotTone } from "../_ui/marks";

/**
 * The verification desk: the queue on the left, the documents side by side on
 * the right, and the decision under each one.
 *
 * Everything this component renders arrives display-ready from the server —
 * labels, byte sizes, the document URL, whether the row may still be decided.
 * That is not ceremony: the vocabularies and the URL builder live in
 * `_lib/verification.ts`, which starts with `import "server-only"`, so pulling
 * them in here would fail the build. The server computing them also keeps one
 * copy of each allow-list rather than two that drift.
 *
 * Documents are only ever loaded for the tutor the reviewer actually opened.
 * Every GET on `/admin/api/documents/...` writes a DocumentView row, so
 * rendering the whole queue's scans at once would fill the log with documents
 * nobody looked at and bury the reads that matter.
 */

/** The three values the server's `isDecision` allow-list accepts. */
type Decision = "approved" | "rejected" | "more-needed";

export type DeskRow = {
  id: string;
  tutorId: string;
  tutorName: string;
  kindLabel: string;
  status: string;
  statusLabel: string;
  createdAt: string;
  /** Built on the server so this component never assembles a document URL. */
  href: string;
};

export type DeskDocument = {
  id: string;
  kindLabel: string;
  status: string;
  statusLabel: string;
  filename: string;
  sizeLabel: string;
  viewCount: number;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  /** `/admin/api/documents/<key>` — the only URL a document may be read from. */
  documentHref: string;
  preview: "image" | "pdf" | "download";
  /** Labels of what a previous reviewer recorded this document as evidencing. */
  recordedTags: string[];
  recordedDegreeCheck: string | null;
  /** False once a decision has been made: a decided document is not re-decided. */
  decidable: boolean;
};

export type DeskDossier = {
  tutorName: string;
  tutorSlug: string;
  tutorVerified: boolean;
  documents: DeskDocument[];
};

export type VerificationDeskProps = {
  rows: DeskRow[];
  dossier: DeskDossier | null;
  /** The document to highlight, from `?doc=`. */
  focusId: string | null;
  /** The tutor whose dossier is open, from `?tutor=`. */
  openTutorId: string | null;
  truncated: boolean;
  /** The closed vocabularies, passed down rather than imported — see above. */
  strengthTags: ReadonlyArray<{ value: string; label: string }>;
  degreeChecks: ReadonlyArray<{ value: string; label: string }>;
};

const TONES: Record<string, DotTone> = {
  pending: "warn",
  approved: "ok",
  rejected: "danger",
  "more-needed": "info",
};

function toneFor(status: string): DotTone {
  return Object.hasOwn(TONES, status) ? TONES[status]! : "idle";
}

const DIALOGS: Record<Decision, { title: (kind: string, who: string) => string; detail: string; confirmLabel: string; tone: "danger" | "normal" }> = {
  approved: {
    title: (kind, who) => `Approve ${who}'s ${kind.toLowerCase()}`,
    detail:
      "Accepts the document as genuine. Once any document is approved the profile shows as verified on the public site, and the reason below is shown to the tutor.",
    confirmLabel: "Approve",
    tone: "normal",
  },
  rejected: {
    title: (kind, who) => `Reject ${who}'s ${kind.toLowerCase()}`,
    detail:
      "The tutor is shown exactly what you write below, so say what was wrong with the document and what would be accepted instead. They will need to upload a replacement — this document cannot be decided again.",
    confirmLabel: "Reject",
    tone: "danger",
  },
  "more-needed": {
    title: (kind, who) => `Ask ${who} for more on their ${kind.toLowerCase()}`,
    detail:
      "For a document that is probably fine but unreadable, cropped, or missing a page. The tutor is shown what you write below and uploads a replacement; this document cannot be decided again.",
    confirmLabel: "Request more",
    tone: "normal",
  },
};

const BUTTON =
  "rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold disabled:opacity-40 disabled:cursor-not-allowed";

/** Defined outside the component so no render ever calls a clock or a formatter twice. */
function tagsFor(bag: Record<string, string[]>, id: string): string[] {
  return Object.hasOwn(bag, id) ? bag[id]! : [];
}

function checkFor(bag: Record<string, string>, id: string): string {
  return Object.hasOwn(bag, id) ? bag[id]! : "";
}

export function VerificationDesk({
  rows,
  dossier,
  focusId,
  openTutorId,
  truncated,
  strengthTags,
  degreeChecks,
}: VerificationDeskProps) {
  const router = useRouter();
  const [tags, setTags] = useState<Record<string, string[]>>({});
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ id: string; kindLabel: string; decision: Decision } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Documents whose bytes would not load — the row survived, the file did not. */
  const [broken, setBroken] = useState<Record<string, boolean>>({});

  function toggleTag(id: string, tag: string) {
    setTags((current) => {
      const chosen = tagsFor(current, id);
      return {
        ...current,
        [id]: chosen.includes(tag) ? chosen.filter((entry) => entry !== tag) : [...chosen, tag],
      };
    });
  }

  async function confirm(reason: string) {
    if (!pending) return;
    setBusy(true);
    setError(null);

    const data = new FormData();
    data.set("verificationId", pending.id);
    data.set("decision", pending.decision);
    data.set("reason", reason);
    for (const tag of tagsFor(tags, pending.id)) data.append("strengthTags", tag);
    const check = checkFor(checks, pending.id);
    if (check) data.set("degreeCheck", check);

    let result: DecisionResult;
    try {
      result = await decideVerificationAction(data);
    } catch {
      // The action does not throw, so reaching here means the request itself
      // failed — a deploy mid-click, or the browser going offline.
      setBusy(false);
      setError("The decision did not reach the server. Nothing was changed. Try again.");
      return;
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }

    setPending(null);
    setNotice(result.message);
    // The queue, the counts and the verified badge are all server-rendered.
    router.refresh();
  }

  const config = pending ? DIALOGS[pending.decision] : null;

  return (
    <>
      {notice && (
        <p
          role="status"
          className="mb-3 rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-ok-50)",
            color: "var(--ac-ok)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {notice}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start">
        {/* ---------------------------------------------------------------- */}
        {/* The queue                                                        */}
        {/* ---------------------------------------------------------------- */}
        <nav
          aria-label="Verification queue"
          className="overflow-hidden rounded-[var(--ac-radius)] border"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        >
          <h2
            className="border-b px-3 py-2 font-semibold"
            style={{
              borderColor: "var(--ac-line)",
              background: "var(--ac-surface-2)",
              color: "var(--ac-ink-2)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {rows.length === 0 ? "Queue" : `Queue — ${rows.length} document${rows.length === 1 ? "" : "s"}`}
          </h2>

          {rows.length === 0 ? (
            <p className="px-3 py-6 text-center" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-sm)" }}>
              Nothing in this queue.
            </p>
          ) : (
            <ul className="max-h-[32rem] overflow-y-auto">
              {rows.map((row) => {
                const open = row.tutorId === openTutorId;
                return (
                  <li key={row.id} className="border-t first:border-t-0" style={{ borderColor: "var(--ac-line)" }}>
                    <Link
                      href={row.href}
                      aria-current={row.id === focusId ? "true" : undefined}
                      className="block px-3 py-2.5"
                      style={{
                        background: open ? "var(--ac-navy-50)" : "var(--ac-surface)",
                        borderLeft: `3px solid ${open ? "var(--ac-navy-500)" : "transparent"}`,
                      }}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span
                          className="truncate font-semibold"
                          style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-sm)" }}
                        >
                          {row.tutorName}
                        </span>
                        <StatusDot tone={toneFor(row.status)} label={row.statusLabel} />
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                          {row.kindLabel}
                        </span>
                        <Timestamp value={row.createdAt} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {truncated && (
            <p
              className="border-t px-3 py-2"
              style={{
                borderColor: "var(--ac-line)",
                background: "var(--ac-surface-2)",
                color: "var(--ac-ink-3)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              Showing the first {rows.length}, pending documents first. There are more than this behind the counts
              above — work these down, or narrow the status, and the rest come into view.
            </p>
          )}
        </nav>

        {/* ---------------------------------------------------------------- */}
        {/* The documents                                                    */}
        {/* ---------------------------------------------------------------- */}
        {!dossier ? (
          <div
            className="rounded-[var(--ac-radius)] border border-dashed p-10 text-center"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" }}
          >
            <p className="font-semibold" style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-base)" }}>
              Pick a document from the queue
            </p>
            <p className="mx-auto mt-1.5 max-w-md" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
              Everything that tutor has filed opens side by side — ID front, ID back and degree — so you can read one
              against another before deciding. Opening a document is recorded against your name.
            </p>
          </div>
        ) : (
          <section aria-label={`${dossier.tutorName}'s documents`} className="min-w-0">
            <header
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--ac-radius)] border px-3 py-2"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
            >
              <div className="min-w-0">
                <h2 className="truncate font-semibold" style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-lg)" }}>
                  {dossier.tutorName}
                </h2>
                <Ref value={dossier.tutorSlug} />
              </div>
              <span
                className="rounded-[var(--ac-radius-sm)] px-2 py-1 font-bold"
                style={{
                  background: dossier.tutorVerified ? "var(--ac-ok-50)" : "var(--ac-surface-2)",
                  color: dossier.tutorVerified ? "var(--ac-ok)" : "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-micro)",
                }}
              >
                {dossier.tutorVerified ? "VERIFIED ON THE PUBLIC SITE" : "NOT VERIFIED"}
              </span>
            </header>

            <div className="grid min-w-0 gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {dossier.documents.map((card) => (
                <article
                  key={card.id}
                  className="flex min-w-0 flex-col overflow-hidden rounded-[var(--ac-radius)] border"
                  style={{
                    borderColor: card.id === focusId ? "var(--ac-navy-500)" : "var(--ac-line)",
                    background: "var(--ac-surface)",
                  }}
                >
                  <div
                    className="flex items-center justify-between gap-2 border-b px-3 py-2"
                    style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                  >
                    <h3 className="truncate font-semibold" style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-sm)" }}>
                      {card.kindLabel}
                    </h3>
                    <StatusDot tone={toneFor(card.status)} label={card.statusLabel} />
                  </div>

                  {/* ------------------------------------------------------ */}
                  {/* The document itself                                    */}
                  {/* ------------------------------------------------------ */}
                  <div
                    className="flex min-h-[14rem] items-center justify-center p-2"
                    style={{ background: "var(--ac-canvas)" }}
                  >
                    {Object.hasOwn(broken, card.id) ? (
                      <p className="px-3 py-6 text-center" style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }}>
                        The file is no longer in private storage, so there is nothing to review. Ask the tutor to upload
                        it again rather than deciding on a document you cannot see.
                      </p>
                    ) : card.preview === "image" ? (
                      // A link, not a lightbox: the browser's own full-size view
                      // zooms, rotates and prints with no code of ours, and the
                      // second read is logged exactly like the first.
                      <a href={card.documentHref} target="_blank" rel="noreferrer" title="Open full size">
                        {/* eslint-disable-next-line @next/next/no-img-element -- a private
                            no-store document of unknown dimensions; routing it through the
                            image optimiser would cache someone's ID scan on disk. */}
                        <img
                          src={card.documentHref}
                          alt={`${card.kindLabel} — ${card.filename}`}
                          className="max-h-[22rem] w-auto max-w-full"
                          onError={() => setBroken((current) => ({ ...current, [card.id]: true }))}
                        />
                      </a>
                    ) : card.preview === "pdf" ? (
                      <iframe
                        src={card.documentHref}
                        title={`${card.kindLabel} — ${card.filename}`}
                        className="h-[22rem] w-full rounded-[var(--ac-radius-sm)] border"
                        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
                      />
                    ) : (
                      <a
                        href={card.documentHref}
                        target="_blank"
                        rel="noreferrer"
                        className={BUTTON}
                        style={{
                          borderColor: "var(--ac-line-strong)",
                          background: "var(--ac-surface)",
                          color: "var(--ac-navy-500)",
                          fontSize: "var(--ac-text-xs)",
                        }}
                      >
                        Open {card.filename}
                      </a>
                    )}
                  </div>

                  <dl
                    className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t px-3 py-2"
                    style={{ borderColor: "var(--ac-line)", fontSize: "var(--ac-text-xs)" }}
                  >
                    <dt style={{ color: "var(--ac-ink-3)" }}>File</dt>
                    <dd className="truncate" style={{ color: "var(--ac-ink-2)" }}>
                      {card.filename} · {card.sizeLabel}
                    </dd>
                    <dt style={{ color: "var(--ac-ink-3)" }}>Filed</dt>
                    <dd style={{ color: "var(--ac-ink-2)" }}>
                      <Timestamp value={card.createdAt} />
                    </dd>
                    <dt style={{ color: "var(--ac-ink-3)" }}>Opened</dt>
                    <dd style={{ color: "var(--ac-ink-2)" }}>
                      {card.viewCount === 0
                        ? "not yet — this is the first look"
                        : `${card.viewCount} time${card.viewCount === 1 ? "" : "s"} before now`}
                    </dd>
                  </dl>

                  {/* ------------------------------------------------------ */}
                  {/* The decision                                           */}
                  {/* ------------------------------------------------------ */}
                  {card.decidable ? (
                    <div className="border-t px-3 py-3" style={{ borderColor: "var(--ac-line)" }}>
                      <fieldset>
                        <legend className="mb-1.5 font-semibold" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                          What does this document evidence?
                        </legend>
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {strengthTags.map((tag) => (
                            <label key={tag.value} className="flex items-center gap-1.5" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                              <input
                                type="checkbox"
                                checked={tagsFor(tags, card.id).includes(tag.value)}
                                onChange={() => toggleTag(card.id, tag.value)}
                              />
                              {tag.label}
                            </label>
                          ))}
                        </div>
                      </fieldset>

                      <label className="mt-2.5 block">
                        <span className="mb-1 block font-semibold" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                          Degree check
                        </span>
                        <select
                          value={checkFor(checks, card.id)}
                          onChange={(event) =>
                            setChecks((current) => ({ ...current, [card.id]: event.target.value }))
                          }
                          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
                          style={{
                            borderColor: "var(--ac-line-strong)",
                            background: "var(--ac-surface)",
                            color: "var(--ac-ink)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          <option value="">Not recorded</option>
                          {degreeChecks.map((check) => (
                            <option key={check.value} value={check.value}>
                              {check.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setPending({ id: card.id, kindLabel: card.kindLabel, decision: "approved" });
                          }}
                          className={BUTTON}
                          style={{
                            borderColor: "var(--ac-ok)",
                            background: "var(--ac-ok-50)",
                            color: "var(--ac-ok)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setPending({ id: card.id, kindLabel: card.kindLabel, decision: "more-needed" });
                          }}
                          className={BUTTON}
                          style={{
                            borderColor: "var(--ac-line-strong)",
                            background: "var(--ac-surface)",
                            color: "var(--ac-ink-2)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          Request more
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setPending({ id: card.id, kindLabel: card.kindLabel, decision: "rejected" });
                          }}
                          className={BUTTON}
                          style={{
                            borderColor: "var(--ac-danger)",
                            background: "var(--ac-danger-50)",
                            color: "var(--ac-danger)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="border-t px-3 py-3" style={{ borderColor: "var(--ac-line)" }}>
                      <p style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                        <strong style={{ color: "var(--ac-ink)" }}>{card.statusLabel}</strong>
                        {card.decidedBy ? ` by ${card.decidedBy}` : ""}
                        {card.decidedAt ? " · " : ""}
                        {card.decidedAt && <Timestamp value={card.decidedAt} />}
                      </p>
                      {card.decisionNote && (
                        <p
                          className="mt-1.5 rounded-[var(--ac-radius-sm)] px-2 py-1.5"
                          style={{
                            background: "var(--ac-surface-2)",
                            color: "var(--ac-ink-2)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          <span className="font-semibold">Shown to the tutor:</span> {card.decisionNote}
                        </p>
                      )}
                      {card.recordedTags.length > 0 && (
                        <p className="mt-1.5" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
                          Evidenced: {card.recordedTags.join(", ")}.
                        </p>
                      )}
                      {card.recordedDegreeCheck && (
                        <p className="mt-1" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
                          Degree check: {card.recordedDegreeCheck}.
                        </p>
                      )}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        )}
      </div>

      {config && pending && (
        <ReasonDialog
          open
          title={config.title(pending.kindLabel, dossier?.tutorName ?? "this tutor")}
          detail={config.detail}
          confirmLabel={config.confirmLabel}
          tone={config.tone}
          busy={busy}
          error={error}
          onCancel={() => {
            if (busy) return;
            setPending(null);
            setError(null);
          }}
          onConfirm={confirm}
        />
      )}
    </>
  );
}
