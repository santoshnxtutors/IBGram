"use client";

import { cloneElement, useId, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { FileText, Link2, Lock } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, tutorButton, tutorField } from "@/components/tutor";
import type { LessonTemplate } from "@/lib/tutor/templates";
import { applyTemplate, durationWarning } from "@/lib/tutor/templates";
import type { TutorResource } from "@/lib/tutor/resources";

import {
  attachResourceAction,
  attachTargetsAction,
  noteTemplateUsedAction,
  retireResourceAction,
  retireTemplateAction,
  saveResourceAction,
  saveTemplateAction,
} from "../_lib/t3-library-actions";

/**
 * The tutor's own library — teacherplan.md §7 Phase T3.
 *
 * Two things a tutor owns outright: the plans they teach from, and the
 * material they teach with. NXtutors sells both inside TutorTwin at
 * ₹3,999/month; §9 decision 3 is that we ship them free, because *"a tutor who
 * writes notes produces a student who sees progress and renews."*
 *
 * ## Why the plan list leads with how often it is used
 *
 * A tutor has four plans they teach weekly and twenty they wrote once. The
 * picker is opened mid-lesson, where scrolling is the cost — so the count is
 * on the row, and the order is by use rather than alphabetical. See
 * `orderTemplates` for the rule.
 *
 * Two things move that count, both through `noteTemplateUsedAction`: "Teach
 * from this" on a row here, and saving a lesson note that a plan was applied
 * to on /tutor/notes. Without them the order and the count are both dead
 * weight, and every row reads "Not taught yet" for ever, which is what it did
 * before they existed.
 */

type Props = {
  templates: LessonTemplate[];
  grouped: Array<{ subject: string; items: TutorResource[] }>;
};

type Result = { ok: true; message: string } | { ok: false; error: string };

export function Library({ templates, grouped }: Props) {
  const [tab, setTab] = useState<"plans" | "resources">("plans");

  return (
    <div className="flex flex-col gap-6">
      {/* Underlined tabs, not a second sunk track: the Teaching strip above is
          the page's nav, and these are only two views of one page. */}
      <div role="tablist" aria-label="Library" className="flex min-w-0 gap-2 border-b" style={{ borderColor: "var(--ac-line-strong)" }}>
        {(["plans", "resources"] as const).map((key) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className="tu-row-link -mb-px inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-t-[var(--ac-radius-sm)] border-b-2 px-3 font-semibold"
            style={
              tab === key
                ? { borderColor: "var(--ac-navy-900)", color: "var(--ac-navy-900)" }
                : { borderColor: "transparent", color: "var(--ac-ink-2)" }
            }
          >
            {key === "plans" ? (
              <>
                Lesson plans
                <span
                  className="tu-fig grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[12px] leading-none"
                  style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
                >
                  {templates.length}
                </span>
              </>
            ) : (
              "Resources"
            )}
          </button>
        ))}
      </div>

      {tab === "plans" ? <Plans templates={templates} /> : <Resources grouped={grouped} />}
    </div>
  );
}

/* ------------------------------------------------------------------- plans */

function Plans({ templates }: { templates: LessonTemplate[] }) {
  const [editing, setEditing] = useState<LessonTemplate | "new" | null>(null);

  return (
    <div className="flex flex-col gap-4">
      {editing ? (
        <PlanForm
          template={editing === "new" ? null : editing}
          onDone={() => setEditing(null)}
        />
      ) : (
        <div>
          <button type="button" onClick={() => setEditing("new")} {...tutorButton("primary")}>
            Write a new plan
          </button>
        </div>
      )}

      {templates.length === 0 ? (
        <EmptyInvite title="No lesson plans yet">
          Write one once and it is one tap away in every lesson note after that — the picker puts the ones you actually
          teach at the top.
        </EmptyInvite>
      ) : (
        <ul className="tu-panel divide-y divide-[var(--ac-line)] overflow-hidden">
          {templates.map((template) => (
            <PlanRow key={template.id} template={template} onEdit={() => setEditing(template)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanRow({ template, onEdit }: { template: LessonTemplate; onEdit: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [teaching, setTeaching] = useState(false);
  const [countedHere, setCountedHere] = useState(false);

  const retire = () => {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("id", template.id);
      const result = (await retireTemplateAction(form)) as Result;
      if (!result.ok) setError(result.error);
    });
  };

  /**
   * Open the note text, and record that the tutor reached for this plan.
   *
   * The count moves on OPENING rather than on copying, because reaching for a
   * plan is the signal the picker's order wants — a tutor who applies a plan
   * and then rewrites the text still taught from it. `noteTemplateUsedAction`
   * says the same thing where it does the increment.
   *
   * Once per row, not once per open: toggling the block shut and open again is
   * the same lesson, and counting it twice would quietly promote whichever
   * plan the tutor fidgeted with.
   *
   * Deliberately NOT inside `start` — that transition belongs to Retire, and
   * borrowing it would put "Retiring…" on the next button and disable it while
   * a counter ticks. The block opens on the click either way; the write is
   * bookkeeping and has nothing to make the tutor wait for.
   */
  const teach = () => {
    setTeaching(true);
    if (countedHere) return;

    setError(null);
    const form = new FormData();
    form.set("id", template.id);

    void noteTemplateUsedAction(form).then(
      (result) => {
        const settled = result as Result;
        if (settled.ok) setCountedHere(true);
        else setError(settled.error);
      },
      // A rejection is the request not arriving, so the count genuinely did
      // not move. Saying so beats leaving the row reading "Not taught yet"
      // with no explanation — which is the bug this control exists to close.
      () => setError("That did not reach us, so this lesson is not counted yet."),
    );
  };

  /**
   * Counted locally as well as in the database, and only once the write came
   * back ok.
   *
   * The action deliberately revalidates nothing — it is bookkeeping fired
   * alongside a real action and must never fail a tutor's save — so without
   * this the row would still read "Not taught yet" immediately after the tutor
   * taught from it, which is the exact wrong-data bug this control closes. A
   * router.refresh() would fix the number by re-sorting the list, moving the
   * row out from under the block the tutor is reading.
   */
  const taught = template.usageCount + (countedHere ? 1 : 0);

  return (
    <li className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            {template.name}
          </p>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {[
              template.subject,
              template.durationMinutes ? `${template.durationMinutes} min` : null,
              // Said in words, not only as a number: "3" alone does not tell
              // a tutor whether that is a lot.
              taught === 0 ? "Not taught yet" : `Taught ${taught} ${taught === 1 ? "time" : "times"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="mt-1.5 line-clamp-2 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
            {template.topics}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={teach}
            aria-expanded={teaching}
            {...tutorButton("primary")}
          >
            Teach from this
          </button>
          <button type="button" onClick={onEdit} {...tutorButton("ghost")}>
            Edit
          </button>
          <button type="button" onClick={retire} disabled={pending} {...tutorButton("ghost")}>
            {pending ? "Retiring…" : "Retire"}
          </button>
        </div>
      </div>

      {/* The private half, marked as private wherever it is shown. */}
      {template.notes && (
        <p
          className="mt-3 flex items-start gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[13px]"
          style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
        >
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            <span className="font-semibold">Only you see this: </span>
            {template.notes}
          </span>
        </p>
      )}

      {teaching && <TeachBlock template={template} onClose={() => setTeaching(false)} />}

      {error && <InlineError className="mt-3">{error}</InlineError>}
    </li>
  );
}

/**
 * What this plan puts in a lesson note, ready to take.
 *
 * The note itself is written on /tutor/notes, one form per class taught, so
 * this hands the text over rather than filling the boxes from here: a note
 * belongs to a class, and the library does not know which class the tutor is
 * writing up. The labels are the note form's own labels, so there is no
 * guessing which box each block goes in.
 *
 * `applyTemplate` composes it, which is the whole point of going through that
 * function: it builds the two family-visible fields from two named fields, so
 * the tutor's private notes ON the plan cannot ride along. That is stated on
 * the page too — a guarantee the tutor cannot see is one they cannot rely on.
 */
function TeachBlock({ template, onClose }: { template: LessonTemplate; onClose: () => void }) {
  const applied = applyTemplate(template);

  return (
    <div className="mt-3 flex flex-col gap-3 rounded-[var(--ac-radius-sm)] p-3 md:p-4" style={{ background: "var(--ac-surface-2)" }}>
      {/* A caption, not a heading: the plans tab has no h3 above this row, so
          a heading element here would be an h1-to-h4 jump for anyone
          navigating by heading, and axe flags that. */}
      <p className="font-semibold" style={{ color: "var(--ac-navy-900)" }}>
        Ready for the lesson note
      </p>

      <CopyField label="What the lesson covered — the family sees this" value={applied.topics} rows={4} />
      {applied.homework && <CopyField label="Homework — the family sees this" value={applied.homework} rows={2} />}

      {template.notes && (
        <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          Your notes on teaching it are not here, and are never copied into a note or a parent report.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Link href="/tutor/notes" {...tutorButton("primary")}>
          Open lesson notes
        </Link>
        <button type="button" onClick={onClose} {...tutorButton("ghost")}>
          Done
        </button>
      </div>
    </div>
  );
}

/**
 * One block of note text, selectable and copyable.
 *
 * Both, not either: `navigator.clipboard` is absent over plain http and in
 * older browsers, and a Copy button that silently does nothing is worse than
 * no button — so the box itself is readonly and selects on focus. Same shape
 * as `ReviewShare`, for the same reason.
 */
function CopyField({ label, value, rows }: { label: string; value: string; rows: number }) {
  const id = useId();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Blocked by the browser. The box is selectable, so there is still a way.
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      <textarea
        id={id}
        readOnly
        rows={rows}
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        {...tutorField("h-auto py-2")}
      />
      <div>
        <button type="button" onClick={copy} {...tutorButton("ghost")}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function PlanForm({ template, onDone }: { template: LessonTemplate | null; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(template?.durationMinutes?.toString() ?? "");

  // Shown as they type, not on submit: a plan built for 90 minutes is a
  // decision, and the moment to question it is while it is being made.
  const lengthNote = useMemo(() => {
    const value = Number(minutes);
    if (!minutes || !Number.isFinite(value)) return null;
    return durationWarning({ durationMinutes: value }, 60);
  }, [minutes]);

  const submit = (form: FormData) => {
    setError(null);
    start(async () => {
      if (template) form.set("id", template.id);
      const result = (await saveTemplateAction(form)) as Result;
      if (result.ok) onDone();
      else setError(result.error);
    });
  };

  return (
    <Panel className="p-4 md:p-5">
      <form action={submit} className="flex flex-col gap-4">
        <h2 className="tu-section">{template ? "Edit plan" : "New plan"}</h2>

        <Field label="Name" hint="What you will look for in a hurry.">
          <input name="name" defaultValue={template?.name ?? ""} required maxLength={80} {...tutorField()} />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Subject" hint="Optional.">
            <input name="subject" defaultValue={template?.subject ?? ""} maxLength={80} {...tutorField()} />
          </Field>
          <Field label="Built for (minutes)" hint="Optional.">
            <input
              name="durationMinutes"
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
              inputMode="numeric"
              {...tutorField("tu-fig")}
            />
          </Field>
        </div>

        {lengthNote && (
          <p className="flex items-center gap-2 text-[13px]" style={{ color: "var(--ac-ink)" }}>
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: "var(--tu-attention)" }} />
            <span>In a 60-minute class: {lengthNote.toLowerCase()}</span>
          </p>
        )}

        <Field label="What it covers" hint="This is copied into your lesson note. The family sees it.">
          <textarea name="topics" defaultValue={template?.topics ?? ""} required rows={4} {...tutorField("h-auto py-2")} />
        </Field>

        <Field label="Homework" hint="Also copied into the note, and the family sees it.">
          <textarea name="homework" defaultValue={template?.homework ?? ""} rows={2} {...tutorField("h-auto py-2")} />
        </Field>

        <Field
          label="Your notes on teaching it"
          hint="Only you ever see this. It is never copied into a lesson note or a parent report."
        >
          <textarea name="notes" defaultValue={template?.notes ?? ""} rows={2} {...tutorField("h-auto py-2")} />
        </Field>

        {error && <InlineError>{error}</InlineError>}

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} {...tutorButton("primary")}>
            {pending ? "Saving…" : "Save plan"}
          </button>
          <button type="button" onClick={onDone} {...tutorButton("ghost")}>
            Cancel
          </button>
        </div>
      </form>
    </Panel>
  );
}

/* --------------------------------------------------------------- resources */

function Resources({ grouped }: { grouped: Props["grouped"] }) {
  const [adding, setAdding] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      {adding ? (
        <ResourceForm onDone={() => setAdding(false)} />
      ) : (
        <div>
          <button type="button" onClick={() => setAdding(true)} {...tutorButton("primary")}>
            Add a file or a link
          </button>
        </div>
      )}

      {grouped.length === 0 ? (
        <EmptyInvite title="Nothing in your library yet">
          Worksheets, past papers you made, a Desmos graph — anything you reach for more than once. You can attach them
          to a class or to one student.
        </EmptyInvite>
      ) : (
        grouped.map((group) => (
          <Section key={group.subject} label={group.subject}>
            <ul className="tu-panel divide-y divide-[var(--ac-line)] overflow-hidden">
              {group.items.map((item) => (
                <ResourceRow key={item.id} resource={item} />
              ))}
            </ul>
          </Section>
        ))
      )}
    </div>
  );
}

type Targets = Awaited<ReturnType<typeof attachTargetsAction>>;

function ResourceRow({ resource }: { resource: TutorResource }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [targets, setTargets] = useState<Targets | null>(null);

  const retire = () => {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("id", resource.id);
      const result = (await retireResourceAction(form)) as Result;
      if (!result.ok) setError(result.error);
    });
  };

  /**
   * Open the picker, loading what it offers on the first open.
   *
   * The fetch sits with the click that causes it rather than in an effect, so
   * closing and reopening reuses what came back. A load that failed is tried
   * again on the next open rather than remembered.
   */
  const toggleAttach = () => {
    const opening = !attaching;
    setAttaching(opening);
    if (!opening || targets?.ok) return;
    setTargets(null);
    void attachTargetsAction().then(setTargets, () =>
      setTargets({ ok: false, error: "That did not reach us. Close this and open it again to retry." }),
    );
  };

  return (
    <li className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            {resource.title}
          </p>
          {resource.description && (
            <p className="mt-0.5 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
              {resource.description}
            </p>
          )}
          {/* Kind is said in a word as well as shown by shape — colour and
              position never carry meaning alone. */}
          <p className="mt-1 flex items-center gap-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {resource.kind === "link" ? (
              <Link2 className="size-4 shrink-0" aria-hidden />
            ) : (
              <FileText className="size-4 shrink-0" aria-hidden />
            )}
            <span className="min-w-0">
              {resource.kind === "link" ? "Link" : "File"}
              {resource.kind === "link" && !resource.url && " · the address is no longer usable"}
              {resource.kind === "file" && !resource.assetId && " · the file is no longer available"}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {resource.url && (
            <a
              href={resource.url}
              target="_blank"
              // noreferrer as well as noopener: the target page should not be
              // told which dashboard URL the tutor came from.
              rel="noopener noreferrer"
              {...tutorButton("ghost")}
            >
              Open
            </a>
          )}
          <button type="button" onClick={toggleAttach} aria-expanded={attaching} {...tutorButton("ghost")}>
            Attach
          </button>
          <button type="button" onClick={retire} disabled={pending} {...tutorButton("ghost")}>
            {pending ? "Removing…" : "Remove"}
          </button>
        </div>
      </div>
      {attaching && <AttachPicker resource={resource} targets={targets} onClose={() => setAttaching(false)} />}
      {error && <InlineError className="mt-3">{error}</InlineError>}
    </li>
  );
}

/**
 * Attach one resource to a class, or to a student.
 *
 * One list with two groups rather than two pickers: "give Asha the worksheet"
 * is one thought, and whether it rides on Tuesday's class or on Asha herself
 * is a detail of it. A native select, because the classes in a fortnight can
 * run long, and a long run of buttons is a scroll where a select is one
 * control.
 *
 * The chosen value carries which kind of id it is, so exactly one of
 * `sessionId` and `studentId` is sent — the action refuses a request carrying
 * both.
 */
function AttachPicker({
  resource,
  targets,
  onClose,
}: {
  resource: TutorResource;
  targets: Targets | null;
  onClose: () => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const selectId = useId();
  const hintId = useId();

  if (targets === null) {
    return (
      <p role="status" className="mt-3 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        Finding your classes and students…
      </p>
    );
  }
  if (!targets.ok) return <InlineError className="mt-3">{targets.error}</InlineError>;

  const { classes, students } = targets.targets;
  if (classes.length === 0 && students.length === 0) {
    return (
      <p className="mt-3 text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
        Nothing to attach it to yet. Classes booked for the next two weeks, and the students you are teaching now,
        appear here.
      </p>
    );
  }

  const submit = (form: FormData) => {
    setError(null);
    setDone(null);
    const choice = String(form.get("target") ?? "");
    const field = choice.startsWith("session:") ? "sessionId" : choice.startsWith("student:") ? "studentId" : null;
    if (!field) {
      setError("Choose a class or a student to attach it to.");
      return;
    }
    start(async () => {
      const payload = new FormData();
      payload.set("resourceId", resource.id);
      payload.set(field, choice.slice(choice.indexOf(":") + 1));
      const result = (await attachResourceAction(payload)) as Result;
      if (result.ok) setDone(result.message);
      else setError(result.error);
    });
  };

  return (
    <form
      action={submit}
      className="mt-3 flex flex-col gap-2.5 rounded-[var(--ac-radius-sm)] p-3 md:p-4"
      style={{ background: "var(--ac-surface-2)" }}
    >
      <label htmlFor={selectId} className="ac-section">
        Attach “{resource.title}” to
      </label>
      <select id={selectId} name="target" defaultValue="" aria-describedby={hintId} {...tutorField()}>
        <option value="" disabled>
          Choose a class or a student
        </option>
        {classes.length > 0 && (
          <optgroup label="Classes in the next two weeks">
            {classes.map((klass) => (
              <option key={klass.id} value={`session:${klass.id}`}>
                {klass.label}
              </option>
            ))}
          </optgroup>
        )}
        {students.length > 0 && (
          <optgroup label="Students">
            {students.map((student) => (
              <option key={student.id} value={`student:${student.id}`}>
                {student.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <p id={hintId} className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        A class keeps it with that lesson; a student has it whichever class they open. Take it back from the
        student&rsquo;s page on your roster.
      </p>

      {error && <InlineError>{error}</InlineError>}
      {done && (
        <p role="status" className="text-[14px] font-semibold" style={{ color: "var(--tu-money)" }}>
          {done}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Attaching…" : "Attach it"}
        </button>
        <button type="button" onClick={onClose} {...tutorButton("ghost")}>
          Done
        </button>
      </div>
    </form>
  );
}

function ResourceForm({ onDone }: { onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<"file" | "link">("link");

  const submit = (form: FormData) => {
    setError(null);
    start(async () => {
      const result = (await saveResourceAction(form)) as Result;
      if (result.ok) onDone();
      else setError(result.error);
    });
  };

  return (
    <Panel className="p-4 md:p-5">
      <form action={submit} className="flex flex-col gap-4">
        <h2 className="tu-section">New resource</h2>

        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Is this a file or a link?</legend>
          {(["link", "file"] as const).map((option) => (
            <label
              key={option}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--ac-radius-sm)] border px-4 text-[14px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ac-navy-700)] md:min-h-10"
              style={{
                borderColor: kind === option ? "var(--ac-navy-900)" : "var(--tu-line-input)",
                background: kind === option ? "var(--ac-navy-50)" : "var(--ac-surface)",
                color: kind === option ? "var(--ac-navy-900)" : "var(--ac-ink-2)",
              }}
            >
              <input
                type="radio"
                name="kind"
                value={option}
                checked={kind === option}
                onChange={() => setKind(option)}
                className="sr-only"
              />
              {option === "link" ? "A link" : "A file"}
            </label>
          ))}
        </fieldset>

        <Field label="Title" hint="What you will recognise it by.">
          <input name="title" required maxLength={140} {...tutorField()} />
        </Field>

        {kind === "link" ? (
          <Field label="Address" hint="Must start http:// or https://.">
            <input name="url" inputMode="url" placeholder="https://www.desmos.com/calculator" {...tutorField()} />
          </Field>
        ) : (
          <FileUpload />
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Subject" hint="Optional — it files it in your library.">
            <input name="subject" maxLength={80} {...tutorField()} />
          </Field>
          <Field label="Description" hint="Optional.">
            <input name="description" maxLength={1000} {...tutorField()} />
          </Field>
        </div>

        {error && <InlineError>{error}</InlineError>}

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} {...tutorButton("primary")}>
            {pending ? "Saving…" : "Add to library"}
          </button>
          <button type="button" onClick={onDone} {...tutorButton("ghost")}>
            Cancel
          </button>
        </div>
      </form>
    </Panel>
  );
}

/**
 * Uploads the chosen file to /api/tutor/resources/ (private storage, owned by
 * this tutor) and hands the form its asset id. The file input has no `name`,
 * so the bytes go once, through the route that checks size and type.
 */
function FileUpload() {
  const [assetId, setAssetId] = useState("");
  const [status, setStatus] = useState<{ tone: "ok" | "error" | "busy"; text: string } | null>(null);
  const upload = async (file: File | undefined) => {
    setAssetId("");
    if (!file) return setStatus(null);
    setStatus({ tone: "busy", text: "Uploading…" });
    const body = new FormData();
    body.set("file", file);
    try {
      const response = await fetch("/api/tutor/resources/", { method: "POST", body });
      const result = (await response.json().catch(() => ({}))) as { assetId?: string; filename?: string; error?: string };
      if (!response.ok || !result.assetId) {
        return setStatus({ tone: "error", text: result.error ?? "That upload did not go through. Try again." });
      }
      setAssetId(result.assetId);
      setStatus({ tone: "ok", text: `${result.filename ?? file.name} is ready to add.` });
    } catch {
      setStatus({ tone: "error", text: "That upload did not go through. Check your connection and try again." });
    }
  };

  return (
    <>
      <Field label="File" hint="PDF, Word, JPG, PNG or WebP, up to 20MB. Only you and the students you attach it to can open it.">
        <input
          type="file"
          accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp"
          onChange={(event) => upload(event.target.files?.[0])}
          {...tutorField("h-auto py-2")}
        />
      </Field>
      <input type="hidden" name="assetId" value={assetId} />
      {status?.tone === "error" ? (
        <InlineError>{status.text}</InlineError>
      ) : status ? (
        <p
          role="status"
          className="text-[13px] font-semibold"
          style={{ color: status.tone === "ok" ? "var(--tu-money)" : "var(--ac-ink-3)" }}
        >
          {status.text}
        </p>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ shared */

/**
 * A label and its hint, tied to the control by `htmlFor`/`id`.
 *
 * The hint is `aria-describedby` rather than part of the label: a screen
 * reader should announce "What it covers", then the hint — not one run-on
 * string every time the field is focused.
 */
function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactElement<{ id?: string; "aria-describedby"?: string }>;
}) {
  const id = useMemo(() => `f-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`, [label]);
  const hintId = `${id}-hint`;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      {cloneElement(children, { id, "aria-describedby": hint ? hintId : undefined })}
      {hint && (
        <p id={hintId} className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </p>
      )}
    </div>
  );
}
