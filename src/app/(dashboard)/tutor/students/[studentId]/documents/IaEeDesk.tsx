"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { EmptyInvite, InlineError, Panel, Section, Timestamp, tutorButton, tutorField } from "@/components/tutor";

import { createIaEeDocumentAction, restoreIaEeRevisionAction, saveIaEeDocumentAction } from "../../../_lib/iaee-actions";
import type { IaEeView } from "../../../_lib/iaee-data";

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
    <div className="flex flex-col gap-6 md:gap-8">
      {error && <InlineError>{error}</InlineError>}
      {message && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
          style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
        >
          {message}
        </p>
      )}

      <Section label={`Documents · ${view.documents.length}`}>
        <div className="flex flex-col gap-3">
          {view.documents.length > 0 && (
            <Panel>
              <ul>
                {view.documents.map((doc, index) => {
                  const current = open?.id === doc.id;
                  return (
                    <li
                      key={doc.id}
                      className={index > 0 ? "border-t" : ""}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      {/* The whole row is the target; the open document sits
                          on the sunk surface with a navy edge. */}
                      <Link
                        href={`${base}?doc=${doc.id}`}
                        aria-current={current ? "page" : undefined}
                        className="tu-row-link flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-4 py-3 md:px-5"
                        style={
                          current
                            ? { background: "var(--ac-surface-2)", boxShadow: "inset 3px 0 0 var(--ac-navy-900)" }
                            : undefined
                        }
                      >
                        <span
                          className="min-w-0 truncate font-semibold"
                          style={{ color: current ? "var(--ac-navy-900)" : "var(--ac-navy-700)" }}
                        >
                          {doc.title}
                        </span>
                        <span className="shrink-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                          Updated <Timestamp value={doc.updatedAt} className="tu-fig" />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )}
          {view.writable ? (
            <form onSubmit={create} className="tu-panel flex flex-col gap-3 p-4 sm:flex-row sm:items-end md:px-5">
              <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="ac-section">New document title</span>
                <input name="title" required maxLength={200} placeholder="e.g. Physics IA draft" {...tutorField()} />
              </label>
              <button
                type="submit"
                disabled={pending}
                {...tutorButton(view.documents.length ? "ghost" : "primary", "w-full sm:w-auto")}
              >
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
          <form key={`${open.id}:${open.version}`} onSubmit={save} className="tu-panel flex flex-col gap-4 p-4 md:p-5">
            <input type="hidden" name="documentId" value={open.id} />
            <input type="hidden" name="version" value={open.version} />
            <label className="flex flex-col gap-1.5">
              <span className="ac-section">Title</span>
              <input
                name="title"
                required
                maxLength={200}
                defaultValue={open.title}
                readOnly={!view.writable}
                {...tutorField()}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="ac-section">Text — leave a blank line between paragraphs</span>
              <textarea
                name="text"
                rows={18}
                defaultValue={open.text}
                readOnly={!view.writable}
                {...tutorField("h-auto py-2.5 leading-relaxed")}
              />
            </label>
            {view.writable && (
              <div className="flex sm:justify-end">
                <button type="submit" disabled={pending} {...tutorButton("primary", "w-full sm:w-auto")}>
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
            <p className="tu-panel px-4 py-4 md:px-5" style={{ color: "var(--ac-ink-2)" }}>
              No saved drafts yet. Each save adds one here.
            </p>
          ) : (
            <Panel>
              <ul>
                {open.revisions.map((rev, index) => (
                  <li
                    key={rev.id}
                    className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3.5 md:px-5 ${index > 0 ? "border-t" : ""}`}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <span className="min-w-0 flex-1 basis-[60%]">
                      <span className="block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                        <span className="font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                          {rev.author}
                        </span>{" "}
                        · <Timestamp value={rev.createdAt} className="tu-fig" />
                      </span>
                      <span className="mt-1 block break-words text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                        {rev.preview || "(empty)"}
                      </span>
                    </span>
                    {view.writable && index > 0 && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => restore(rev.id)}
                        aria-label={`Restore the draft saved by ${rev.author}`}
                        {...tutorButton("ghost", "w-full sm:w-auto")}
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
