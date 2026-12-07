"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EyeOff, Lock, PencilLine } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, Skeleton, Spine, StatusDot, tutorButton } from "@/components/tutor";
import { type LessonTemplate, applyTemplate, durationWarning } from "@/lib/tutor/templates";

import { HomeworkFiles } from "../homework/HomeworkFiles";
import { type Attachment, AttachedResources } from "../library/AttachedResources";
import { PinnedDoubts } from "./PinnedDoubts";
import { noteHomeworkAction, saveLessonNoteAction } from "../_lib/t3-actions";
import { classLibraryAction, noteTemplateUsedAction } from "../_lib/t3-library-actions";
import type { NoteDesk as NoteDeskData, NoteRow } from "../_lib/t3-data";

/**
 * Writing up a class.
 *
 * ## The private note is a different colour because it is a different thing
 *
 * `LessonNote` keeps it in its own column so the family's copy can be BUILT
 * from named fields rather than FILTERED of a spread. That guarantee is worth
 * nothing if the tutor cannot tell which box they are typing in, so the
 * private box is tinted, locked-icon labelled, and says in words that the
 * family never sees it — above the box, not under it.
 *
 * ## Why sharing is a checkbox and not a second screen
 *
 * A tutor writing up a class has already decided whether the parent should see
 * it. Making that a separate step means a backlog of notes nobody shared,
 * which is the same as not writing them.
 */

const area = "w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-2 text-[length:var(--ac-text-sm)]";
const areaStyle = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

type ClassLibrary = Awaited<ReturnType<typeof classLibraryAction>>;
type TrackedHomework = Awaited<ReturnType<typeof noteHomeworkAction>>;

/** A note not written yet has no tracked homework, so there is nothing to wait for. */
const NOTHING_TRACKED: TrackedHomework = { ok: true, homework: null };

/**
 * The library as it bears on this class: plans to start the note from, and
 * what is already attached to the class.
 *
 * Asked for when the form opens, not with the desk. Which plans lead depends
 * on the class's subject, and most classes on the desk are never opened, so
 * loading every plan for every row would pay for lists nobody reads.
 */
function FromLibrary({
  session,
  onApply,
}: {
  session: NoteRow["session"];
  onApply: (plan: LessonTemplate) => void;
}) {
  const [library, setLibrary] = useState<ClassLibrary | null>(null);
  const [open, setOpen] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void classLibraryAction(session.id).then(
      (result) => {
        if (live) setLibrary(result);
      },
      () => {
        if (live) setLibrary({ ok: false, error: "Your lesson plans did not load. Close this note and open it again to retry." });
      },
    );
    return () => {
      live = false;
    };
  }, [session.id]);

  if (library === null) return <Skeleton lines={1} height={44} label="Loading your lesson plans" />;
  // A sentence rather than an alert: the note itself can still be written.
  if (!library.ok) {
    return (
      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {library.error}
      </p>
    );
  }

  const { templates, resources } = library;
  const attached = resources.map(
    (resource): Attachment => ({ resource, target: { kind: "session", sessionId: session.id }, on: null }),
  );

  return (
    <div
      className="flex flex-col gap-3 rounded-[var(--ac-radius-sm)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
    >
      {templates.length === 0 ? (
        // No link to the library: leaving this page mid-note loses what is typed.
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          No lesson plans yet. Write one once in your library and it is one tap away here, in every note.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div>
            <button type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} {...tutorButton("ghost")}>
              {open ? "Hide lesson plans" : `Start from a lesson plan · ${templates.length}`}
            </button>
          </div>

          {open && (
            // In the order they arrive: the server puts this subject's plans
            // first, then the ones taught most recently.
            <ul>
              {templates.map((plan, index) => {
                const warning = durationWarning(plan, session.durationMinutes);
                return (
                  <li
                    key={plan.id}
                    className={index > 0 ? "flex flex-wrap items-start justify-between gap-2 border-t py-2" : "flex flex-wrap items-start justify-between gap-2 py-2"}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {plan.name}
                      </span>
                      <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        {[plan.subject, plan.durationMinutes ? `${plan.durationMinutes} min` : null]
                          .filter(Boolean)
                          .join(" · ") || "No subject or length set"}
                      </span>
                      {warning && (
                        <span className="mt-0.5 block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
                          {warning}
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onApply(plan);
                        setApplied(plan.name);
                      }}
                      {...tutorButton("ghost")}
                    >
                      Use this plan
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {applied && (
            <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
              &ldquo;{applied}&rdquo; is in the boxes below — edit it before saving. Your private notes on the plan are
              never copied.
            </p>
          )}
        </div>
      )}

      {attached.length > 0 && (
        <div>
          <p className="ac-section mb-1">Attached to this class · the student sees these</p>
          <AttachedResources items={attached} />
        </div>
      )}
    </div>
  );
}

function NoteForm({ row, onSaved }: { row: NoteRow; onSaved: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [rating, setRating] = useState<number | null>(row.note?.studentRating ?? null);
  const [tracked, setTracked] = useState<TrackedHomework | null>(row.note ? null : NOTHING_TRACKED);
  const [uploading, setUploading] = useState(false);
  const topicsRef = useRef<HTMLTextAreaElement>(null);
  const homeworkRef = useRef<HTMLTextAreaElement>(null);
  /** Plans applied since the last save. Each is counted once that save lands. */
  const appliedPlans = useRef(new Set<string>());
  const id = row.session.id;
  const written = row.note !== null;

  /**
   * The due date and files of homework already set, before the form may save.
   *
   * They live on the `Homework` row, not on the desk's note, and the save
   * writes whatever the form holds — so a save sent before this answers would
   * carry no date and no files and strip both from homework the student is
   * already working to.
   */
  useEffect(() => {
    if (!written) return;
    let live = true;
    void noteHomeworkAction(id).then(
      (result) => {
        if (live) setTracked(result);
      },
      () => {
        if (live) {
          setTracked({ ok: false, error: "The homework's due date and files did not load. Close this note and open it again to retry." });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [id, written]);

  /**
   * Append a plan to the two boxes the family sees.
   *
   * Through `applyTemplate` and nothing else: it builds both values from the
   * plan's two family-visible fields and appends to what is already typed, so
   * the tutor's private notes on the plan cannot ride along and nothing typed
   * is lost. Written straight onto the fields, as `PinnedDoubts` does, because
   * the form is uncontrolled.
   */
  function applyPlan(plan: LessonTemplate) {
    const topics = topicsRef.current;
    const homework = homeworkRef.current;
    if (!topics || !homework) return;

    const next = applyTemplate(plan, { topics: topics.value, homework: homework.value });
    topics.value = next.topics;
    homework.value = next.homework;
    for (const field of [topics, homework]) field.dispatchEvent(new Event("input", { bubbles: true }));
    appliedPlans.current.add(plan.id);
  }

  function submit(formData: FormData) {
    setError(null);
    // Taken now, not after the await: a plan applied while this save is in
    // flight is not in the text being saved.
    const plans = [...appliedPlans.current];
    start(async () => {
      formData.set("sessionId", id);
      formData.set("studentRating", rating === null ? "" : String(rating));
      const result = await saveLessonNoteAction(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      /**
       * Counted on the save, not on the apply: a plan applied to a note that
       * is then closed unsaved was not taught from.
       *
       * Fired, not awaited. The count is bookkeeping, and
       * `noteTemplateUsedAction` says why it must never hold up or fail the
       * save; a lost one costs the plan a place in the picker, nothing more.
       */
      for (const planId of plans) {
        appliedPlans.current.delete(planId);
        const usage = new FormData();
        usage.set("id", planId);
        void noteTemplateUsedAction(usage).catch(() => undefined);
      }
      onSaved();
    });
  }

  return (
    <form action={submit} className="mt-3 flex flex-col gap-3">
      <FromLibrary session={row.session} onApply={applyPlan} />

      <div>
        <label htmlFor={`topics-${id}`} className="ac-section mb-1 block">
          What the lesson covered — the family sees this
        </label>
        <textarea
          ref={topicsRef}
          id={`topics-${id}`}
          name="topicsCovered"
          required
          minLength={3}
          maxLength={4000}
          rows={3}
          defaultValue={row.note?.topicsCovered ?? ""}
          placeholder="Projectile motion — resolved the components, worked through two past-paper questions."
          className={area}
          style={areaStyle}
        />
      </div>

      {/* Above the homework box, because that is where it is inserted. */}
      <PinnedDoubts
        doubts={row.doubts}
        homeworkFieldId={`homework-${id}`}
        buildHomework={row.doubtHomework}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
        <div className="min-w-0">
          <label htmlFor={`homework-${id}`} className="ac-section mb-1 block">
            Homework — the family sees this
          </label>
          <textarea
            ref={homeworkRef}
            id={`homework-${id}`}
            name="homework"
            maxLength={4000}
            rows={2}
            defaultValue={row.note?.homework ?? ""}
            placeholder="Paper 2, questions 4 to 7."
            className={area}
            style={areaStyle}
          />
        </div>
        <div className="min-w-0">
          {tracked?.ok ? (
            <>
              <label htmlFor={`due-${id}`} className="ac-section mb-1 block">
                Due by
              </label>
              <input
                id={`due-${id}`}
                name="homeworkDue"
                type="date"
                defaultValue={tracked.homework?.due ?? ""}
                className={`${area} min-h-11`}
                style={areaStyle}
              />
            </>
          ) : tracked === null ? (
            <Skeleton lines={1} height={44} label="Loading the due date" />
          ) : null}
        </div>
      </div>

      {tracked?.ok ? (
        <HomeworkFiles
          id={`files-${id}`}
          name="homeworkFiles"
          label="Files for the homework — the student sees these"
          initial={tracked.homework?.files ?? []}
          target={{ sessionId: id }}
          onBusyChange={setUploading}
        />
      ) : (
        tracked && !tracked.ok && <InlineError>{tracked.error}</InlineError>
      )}

      {tracked?.ok && (tracked.homework?.handedIn ?? 0) > 0 && (
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Your student has handed this homework in, so it stays on the note.{" "}
          {/* A new tab: the form is uncontrolled and leaving it loses the note. */}
          <a
            href="/tutor/homework/"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold underline underline-offset-2"
            style={{ color: "var(--ac-navy-500)" }}
          >
            Mark it<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      )}

      <fieldset>
        <legend className="ac-section mb-1">How the lesson went, out of 5 — only you see this</legend>
        <div className="grid grid-cols-6 gap-1.5">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setRating(value)}
              aria-pressed={rating === value}
              className="ac-num inline-flex min-h-11 items-center justify-center rounded-[var(--ac-radius-sm)] border font-semibold tabular-nums"
              style={
                rating === value
                  ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                  : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }
              }
            >
              {value}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRating(null)}
            aria-pressed={rating === null}
            className="inline-flex min-h-11 items-center justify-center rounded-[var(--ac-radius-sm)] border text-[length:var(--ac-text-xs)] font-semibold"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-3)" }}
          >
            None
          </button>
        </div>
      </fieldset>

      <div className="rounded-[var(--ac-radius-sm)] border p-2.5" style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}>
        <label htmlFor={`private-${id}`} className="ac-section mb-1 flex items-center gap-1.5">
          <Lock className="size-3.5" aria-hidden /> Private note — the family never sees this
        </label>
        <textarea
          id={`private-${id}`}
          name="privateNote"
          maxLength={4000}
          rows={2}
          defaultValue={row.note?.privateNote ?? ""}
          placeholder="Struggling with algebra rather than with the physics. Worth raising with the parents gently."
          className={area}
          style={{ ...areaStyle, background: "var(--ac-surface)" }}
        />
      </div>

      <label className="flex min-h-11 items-center gap-2.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
        <input
          type="checkbox"
          name="sharedWithParent"
          defaultChecked={row.note?.sharedWithParent ?? true}
          className="size-5 shrink-0"
        />
        <span className="min-w-0">Send the topics and the homework to the family now</span>
      </label>

      {error && <InlineError>{error}</InlineError>}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending || uploading || !tracked?.ok} {...tutorButton("primary")}>
          {pending ? "Saving…" : uploading ? "Waiting for the upload…" : row.note ? "Update the note" : "Save the note"}
        </button>
      </div>
    </form>
  );
}

function NoteBlock({ row, startOpen, onSaved }: { row: NoteRow; startOpen: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(startOpen);

  return (
    <div className="px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {row.session.subject} · {row.session.studentName}
          </span>
          <span className="ac-num block truncate text-[length:var(--ac-text-xs)] tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
            {row.session.date} {row.session.clock}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {row.note &&
            (row.note.sharedWithParent ? (
              <StatusDot tone="ok" label="Shared" />
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                <EyeOff className="size-3.5" aria-hidden /> Not shared
              </span>
            ))}
          <button type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} {...tutorButton("ghost")}>
            <PencilLine className="size-4" aria-hidden /> {open ? "Close" : row.note ? "Edit" : "Write it up"}
          </button>
        </span>
      </div>

      {!open && row.note && (
        <p className="mt-1.5 line-clamp-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {row.note.topicsCovered}
        </p>
      )}

      {open && <NoteForm row={row} onSaved={onSaved} />}
    </div>
  );
}

export function NoteDesk({ desk }: { desk: NoteDeskData }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="flex flex-col gap-7">
      <Section
        label={`To write up${desk.awaiting.length > 0 ? ` · ${desk.awaiting.length}` : ""}`}
        action={
          <Link href="/tutor/homework/" {...tutorButton("ghost")}>
            Handed-in homework
          </Link>
        }
      >
        {desk.awaiting.length === 0 ? (
          <EmptyInvite title="Every class you have taught is written up">
            A class appears here once you have marked it taught. The write-up is what fills the student&rsquo;s
            attainment band and what the weekly parent report is built from, so there is nothing to compose twice.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {desk.awaiting.map((row, index) => (
                <li
                  key={row.session.id}
                  className={index > 0 ? "border-t" : undefined}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <Spine state="attention">
                    <NoteBlock row={row} startOpen={index === 0} onSaved={refresh} />
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label="Written">
        {desk.written.length === 0 ? (
          <EmptyInvite title="No notes yet">
            Notes you write stay here so you can correct one, or share a note you held back once you have spoken to the
            family.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {desk.written.map((row, index) => (
                <li
                  key={row.session.id}
                  className={index > 0 ? "border-t" : undefined}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <Spine state={row.note?.sharedWithParent ? "done" : "idle"}>
                    <NoteBlock row={row} startOpen={false} onSaved={refresh} />
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </div>
  );
}
