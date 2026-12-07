import type { Metadata } from "next";

import { EmptyInvite, NotMigrated, PageTitle, Panel, Section, Spine } from "@/components/tutor";

import { ReviewForm } from "./ReviewForm";
import { loadHandedIn, type HandedIn } from "../_lib/homework-data";
import { TeachingNav } from "../_lib/teaching-nav";
import { MIGRATION_PENDING, tutorScope } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Homework" };
export const dynamic = "force-dynamic";

/** One piece of handed-in work: what was set, what came back, and the review. */
function Work({ item }: { item: HandedIn }) {
  return (
    <div className="px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {item.subject} · {item.studentName}
          </span>
          <span className="ac-num block text-[length:var(--ac-text-xs)] tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
            Set in the class on {item.setOn}
            {item.due ? ` · due ${item.due}` : " · no due date"}
          </span>
        </span>
        <span
          className="ac-num shrink-0 text-[length:var(--ac-text-sm)] tabular-nums"
          style={{ color: item.late ? "var(--ac-warn)" : "var(--ac-ink-3)" }}
        >
          {item.late ? "Handed in late" : "Handed in"} · {item.submittedAt}
        </span>
      </div>

      <p className="mt-1.5 whitespace-pre-line text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        {item.homework}
      </p>
      {item.body && (
        <p className="mt-2 whitespace-pre-line" style={{ color: "var(--ac-ink)" }}>
          {item.body}
        </p>
      )}
      {item.files.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {item.files.map((file) => (
            <li key={file.url} className="min-w-0 truncate text-[length:var(--ac-text-sm)]">
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
                style={{ color: "var(--ac-navy-500)" }}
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
            <Spine state={state}>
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
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Homework"
        lede="What your students handed in. Give a mark, a line of feedback, or both — the student is told, and sees it under the homework on their Classes page."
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
