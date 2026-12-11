import type { Metadata } from "next";
import { FileText } from "lucide-react";

import { EmptyInvite, NotMigrated, PageTitle, Panel, Section, Spine } from "@/components/tutor";

import { ReviewForm } from "./ReviewForm";
import { loadHandedIn, type HandedIn } from "../_lib/homework-data";
import { TeachingNav } from "../_lib/teaching-nav";
import { MIGRATION_PENDING, tutorScope } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Homework" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/** One piece of handed-in work: what was set, what came back, and the review. */
function Work({ item }: { item: HandedIn }) {
  return (
    <div className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {item.subject} · {item.studentName}
          </span>
          <span className="mt-0.5 block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            Set in the class on <span className="tu-fig">{item.setOn}</span>
            {item.due ? (
              <>
                {" "}
                · due <span className="tu-fig">{item.due}</span>
              </>
            ) : (
              " · no due date"
            )}
          </span>
        </span>
        <span
          className="inline-flex min-h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold"
          style={
            item.late
              ? { background: "var(--tu-attention-soft)", color: "var(--ac-ink)" }
              : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
          }
        >
          {item.late && <span aria-hidden className="size-1.5 rounded-full" style={{ background: "var(--tu-attention)" }} />}
          {item.late ? "Handed in late" : "Handed in"} · <span className="tu-fig">{item.submittedAt}</span>
        </span>
      </div>

      {/* What was set, in a sunk well, so the student's answer below reads as theirs. */}
      <p
        className="mt-3 whitespace-pre-line rounded-[var(--ac-radius-sm)] px-3 py-2 text-[13px]"
        style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
      >
        {item.homework}
      </p>
      {item.body && (
        <p className="mt-3 whitespace-pre-line" style={{ color: "var(--ac-ink)" }}>
          {item.body}
        </p>
      )}
      {item.files.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {item.files.map((file) => (
            <li key={file.url} className="flex min-w-0 items-center gap-2 text-[14px]">
              <FileText className="size-4 shrink-0" aria-hidden style={{ color: "var(--ac-ink-3)" }} />
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 truncate font-semibold underline underline-offset-2"
                style={{ color: "var(--ac-navy-700)" }}
              >
                {file.name}
              </a>
            </li>
          ))}
        </ul>
      )}

      <ReviewForm submissionId={item.id} version={item.version} mark={item.mark} feedback={item.feedback} />
    </div>
  );
}

function WorkList({ items, state }: { items: HandedIn[]; state: "attention" | "done" }) {
  return (
    <Panel>
      <ul>
        {items.map((item, index) => (
          <li
            key={item.id}
            className={index > 0 ? "border-t" : undefined}
            style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
          >
            <Spine state={state} className="pl-0">
              <Work item={item} />
            </Spine>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export default async function TutorHomeworkPage() {
  const scope = await tutorScope();
  const handedIn = scope ? await loadHandedIn(scope) : null;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Homework"
        lede="What your students handed in. Give a mark, a line of feedback, or both — the student is told and sees it under the homework on their Classes page."
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Homework belongs to a tutor profile. Once yours exists, the work your students hand in arrives here.
        </EmptyInvite>
      ) : handedIn === MIGRATION_PENDING ? (
        <NotMigrated what="Homework" />
      ) : (
        <>
          <Section label={`Waiting for your mark${handedIn!.waiting.length > 0 ? ` · ${handedIn!.waiting.length}` : ""}`}>
            {handedIn!.waiting.length === 0 ? (
              <EmptyInvite title="Nothing waiting">
                Homework you set in a lesson note arrives here once your student hands it in. Give it a due date in the
                note and the student sees it — and sees it go overdue.
              </EmptyInvite>
            ) : (
              <WorkList items={handedIn!.waiting} state="attention" />
            )}
          </Section>

          {handedIn!.marked.length > 0 && (
            <Section label="Marked recently">
              <WorkList items={handedIn!.marked} state="done" />
            </Section>
          )}
        </>
      )}
    </div>
  );
}
