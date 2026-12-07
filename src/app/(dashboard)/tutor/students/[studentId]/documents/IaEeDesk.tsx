"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { EmptyInvite, InlineError, Panel, Section, Timestamp, tutorButton } from "@/components/tutor";

import { createIaEeDocumentAction, restoreIaEeRevisionAction, saveIaEeDocumentAction } from "../../../_lib/iaee-actions";
import type { IaEeView } from "../../../_lib/iaee-data";

const FIELD = "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-base)]";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

type Answer = { ok: true; message: string; id?: string } | { ok: false; error: string };

export function IaEeDesk({ view }: { view: IaEeView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const base = `/tutor/students/${view.studentId}/documents`;

  const run = (action: () => Promise<Answer>, then?: (answer: Answer & { ok: true }) => void) =>
    start(async () => {
      setError(null);
      setMessage(null);
      const answer = await action();
      if (!answer.ok) return setError(answer.error);
      setMessage(answer.message);
      if (then) then(answer);
      else router.refresh();
    });

  const create = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    data.set("studentId", view.studentId);
    const formEl = event.currentTarget;
    run(
      () => createIaEeDocumentAction(data),
      (answer) => {
        formEl.reset();
        router.push(answer.id ? `${base}?doc=${answer.id}` : base);
      },
    );
  };

  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(() => saveIaEeDocumentAction(data));
  };

  const restore = (revisionId: string) => {
    const data = new FormData();
    data.set("revisionId", revisionId);
    run(() => restoreIaEeRevisionAction(data));
  };

  const open = view.open;

  return (
    <div className="flex flex-col gap-7">
      {error && <InlineError>{error}</InlineError>}
      {message && (
        <p role="status" style={{ color: "var(--ac-ok)" }}>
          {message}
        </p>
      )}

      <Section label={`Documents · ${view.documents.length}`}>
        <div className="flex flex-col gap-3">
          {view.documents.length > 0 && (
            <Panel>
              <ul>
                {view.documents.map((doc, index) => (
                  <li
                    key={doc.id}
                    className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5 ${index > 0 ? "border-t" : ""}`}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <Link
                      href={`${base}?doc=${doc.id}`}
                      aria-current={open?.id === doc.id ? "page" : undefined}
                      className="min-w-0 truncate font-semibold"
                      style={{ color: open?.id === doc.id ? "var(--ac-ink)" : "var(--ac-azure-600)" }}
                    >
                      {doc.title}
                    </Link>
                    <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      Updated <Timestamp value={doc.updatedAt} />
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {view.writable ? (
            <form onSubmit={create} className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="ac-section">New document title</span>
                <input name="title" required maxLength={200} placeholder="e.g. Physics IA draft" className={FIELD} style={FIELD_STYLE} />
              </label>
              <button type="submit" disabled={pending} {...tutorButton(view.documents.length ? "ghost" : "primary")}>
                Start a document
              </button>
            </form>
          ) : (
            view.documents.length === 0 && (
              <EmptyInvite title="No IA / EE documents">
                This student has finished with you, and no documents were written together.
              </EmptyInvite>
            )
          )}
        </div>
      </Section>

      {open && (
        <Section label="Draft">
          <form key={`${open.id}:${open.version}`} onSubmit={save} className="flex flex-col gap-3">
            <input type="hidden" name="documentId" value={open.id} />
            <input type="hidden" name="version" value={open.version} />
            <label className="flex flex-col gap-1">
              <span className="ac-section">Title</span>
              <input name="title" required maxLength={200} defaultValue={open.title} readOnly={!view.writable} className={FIELD} style={FIELD_STYLE} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="ac-section">Text — leave a blank line between paragraphs</span>
              <textarea
                name="text"
                rows={18}
                defaultValue={open.text}
                readOnly={!view.writable}
                className={`${FIELD} py-2 leading-relaxed`}
                style={FIELD_STYLE}
              />
            </label>
            {view.writable && (
              <div>
                <button type="submit" disabled={pending} {...tutorButton("primary")}>
                  {pending ? "Saving…" : "Save draft"}
                </button>
              </div>
            )}
          </form>
        </Section>
      )}

      {open && (
        <Section label={`History · ${open.revisions.length}`}>
          {open.revisions.length === 0 ? (
            <p style={{ color: "var(--ac-ink-2)" }}>No saved drafts yet. Each save adds one here.</p>
          ) : (
            <Panel>
              <ul>
                {open.revisions.map((rev, index) => (
                  <li
                    key={rev.id}
                    className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3 ${index > 0 ? "border-t" : ""}`}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <span className="min-w-0 flex-1 basis-[60%]">
                      <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        {rev.author} · <Timestamp value={rev.createdAt} />
                      </span>
                      <span className="mt-0.5 block break-words text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                        {rev.preview || "(empty)"}
                      </span>
                    </span>
                    {view.writable && index > 0 && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => restore(rev.id)}
                        aria-label={`Restore the draft saved by ${rev.author}`}
                        {...tutorButton("ghost")}
                      >
                        Restore
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </Section>
      )}
    </div>
  );
}
