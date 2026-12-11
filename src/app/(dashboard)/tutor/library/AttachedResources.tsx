"use client";

import { useState, useTransition } from "react";

import { InlineError, tutorButton } from "@/components/tutor";
import { type ResourceTarget, type TutorResource, resourceLinkKey } from "@/lib/tutor/resources";

import { detachResourceAction } from "../_lib/t3-library-actions";

/**
 * Material attached to a class or to a student, with the control to take it
 * back.
 *
 * One component for both places attachments are listed — a student's record,
 * and the note form for one class — because detaching is the same write from
 * either. The payload is built from `target`, which by its type holds exactly
 * one of the two ids, so neither surface can send both: the one request
 * `detachResourceAction` refuses.
 */

export type Attachment = {
  resource: TutorResource;
  target: ResourceTarget;
  /** What it is attached to, in words. Null where the surface already says. */
  on: string | null;
};

export function AttachedResources({ items }: { items: Attachment[] }) {
  return (
    <ul>
      {items.map((item, index) => (
        <AttachedRow key={resourceLinkKey(item.resource.id, item.target)} item={item} divided={index > 0} />
      ))}
    </ul>
  );
}

function AttachedRow({ item, divided }: { item: Attachment; divided: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [detached, setDetached] = useState(false);

  const detach = () => {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("resourceId", item.resource.id);
      if (item.target.kind === "session") form.set("sessionId", item.target.sessionId);
      else form.set("studentId", item.target.studentId);
      const result = await detachResourceAction(form);
      if (result.ok) setDetached(true);
      else setError(result.error);
    });
  };

  return (
    <li className={divided ? "border-t py-3" : "py-3"} style={divided ? { borderColor: "var(--ac-line)" } : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            {item.resource.title}
          </p>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {[item.resource.kind === "link" ? "Link" : "File", item.on].filter(Boolean).join(" · ")}
          </p>
        </div>

        {detached ? (
          // Marked rather than removed: the page is not re-read after a
          // detach, and a row that silently disappears answers nothing.
          <p role="status" className="text-[13px] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
            Detached — they no longer see it.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {item.resource.url && (
              <a href={item.resource.url} target="_blank" rel="noopener noreferrer" {...tutorButton("ghost")}>
                Open
              </a>
            )}
            <button type="button" onClick={detach} disabled={pending} {...tutorButton("ghost")}>
              {pending ? "Detaching…" : "Detach"}
            </button>
          </div>
        )}
      </div>
      {error && <InlineError className="mt-2">{error}</InlineError>}
    </li>
  );
}
