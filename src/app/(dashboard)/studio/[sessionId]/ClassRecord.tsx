import Link from "next/link";

import { NotMigrated, PageTitle, Panel, Section } from "@/components/tutor";
import type { ClassRecord } from "@/lib/student/class-record";
import { RECAP_EMPTY, RECAP_HEADINGS, RECAP_SECTION_ORDER } from "@/lib/studio/recap";

import { BoardStill, LocalWhen } from "./BoardStill";

/**
 * "What we covered", for whichever side of the class is reading it.
 *
 * Lives beside `Board.tsx` and `Recap.tsx` because it is the after-class
 * half of both, and because the student's route and the tutor's both mount
 * it — one record, so the two cannot drift into describing one lesson twice.
 *
 * Sections run in the recap's own fixed order. A section with nothing in it
 * says so in the recap's own sentence; a section whose source is missing on
 * this database says THAT instead, because "no questions were pinned" about
 * a class whose questions cannot be read is a confident wrong answer.
 */

type Loaded = Extract<ClassRecord, { state: "ok" }>;

const muted = { color: "var(--ac-ink-3)" } as const;
const body = { color: "var(--ac-ink-2)" } as const;

function Empty({ children }: { children: string }) {
  return (
    <Panel className="px-4 py-3.5">
      <p style={body}>{children}</p>
    </Panel>
  );
}

export function ClassRecordView({
  record,
  back,
}: {
  record: Loaded;
  back: { href: string; label: string };
}) {
  const byKey = new Map(record.sections.map((section) => [section.key, section]));

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="What we covered"
        lede={`${record.subject} with ${record.tutorName}, for ${record.studentName}.`}
        actions={
          <Link
            href={back.href}
            className="inline-flex min-h-11 items-center rounded-[var(--ac-radius-sm)] border px-3.5 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          >
            {back.label}
          </Link>
        }
      >
        <p className="ac-num tabular-nums text-[length:var(--ac-text-sm)]" style={muted}>
          <LocalWhen at={record.scheduledAt} />
        </p>
      </PageTitle>

      {record.status === "cancelled" && <Empty>This class was cancelled, so nothing was taught in it.</Empty>}

      {record.editedRecap && (
        <Section label="From your tutor">
          <Panel className="px-4 py-3.5">
            <p className="text-[length:var(--ac-text-sm)]" style={muted}>
              Written up <LocalWhen at={record.editedRecap.at} />
            </p>
            <p className="mt-2 min-w-0 whitespace-pre-wrap break-words" style={{ color: "var(--ac-ink)" }}>
              {record.editedRecap.body}
            </p>
          </Panel>
        </Section>
      )}

      {RECAP_SECTION_ORDER.map((key) => {
        // A note that exists and is held back is not "nothing was written
        // down", which is what the recap's empty sentence would say here.
        if (record.noteWithheld && (key === "topics" || key === "homework")) {
          return (
            <Section key={key} label={RECAP_HEADINGS[key]}>
              <Empty>Your tutor has written this up but not shared it yet.</Empty>
            </Section>
          );
        }

        if (key === "board") {
          // The syllabus points the tutor tagged the pages with, when any were.
          const tagged = byKey.get("board");
          return (
            <Section key={key} label={RECAP_HEADINGS.board}>
              {tagged && !tagged.empty && (
                <Panel className="mb-3 px-4 py-3.5">
                  <ul className="flex flex-col gap-1.5">
                    {tagged.lines.map((line, index) => (
                      <li key={index} className="min-w-0" style={{ color: "var(--ac-ink)" }}>
                        {line}
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
              {!record.studioMigrated ? (
                <NotMigrated what="The classroom board" />
              ) : record.boards.length === 0 ? (
                <Empty>{RECAP_EMPTY.board}</Empty>
              ) : (
                <Panel className="px-4">
                  <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                    {record.boards.map((still, index) => (
                      <li key={still.id} className="flex min-w-0 flex-col gap-2 py-3.5">
                        <p className="text-[length:var(--ac-text-sm)]" style={body}>
                          {still.page
                            ? `Page ${still.page}${still.name ? ` · ${still.name}` : ""}`
                            : `Board ${index + 1} of ${record.boards.length}`}{" "}
                          · saved{" "}
                          <LocalWhen at={still.at} show="time" />
                        </p>
                        <BoardStill sessionId={record.sessionId} snapshotId={still.id} paper={still.paper} />
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
            </Section>
          );
        }

        if (key === "doubts") {
          return (
            <Section key={key} label={RECAP_HEADINGS.doubts}>
              {!record.studioMigrated ? (
                <NotMigrated what="Pinned questions" />
              ) : record.doubts.length === 0 ? (
                <Empty>{RECAP_EMPTY.doubts}</Empty>
              ) : (
                <Panel className="px-4">
                  <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                    {record.doubts.map((doubt) => (
                      // Anchored, because the tutor's note desk links straight to one doubt.
                      <li key={doubt.id} id={`doubt-${doubt.id}`} className="flex min-w-0 scroll-mt-20 flex-col gap-2 py-3.5">
                        <p className="min-w-0" style={{ color: "var(--ac-ink)" }}>
                          &ldquo;{doubt.text}&rdquo;
                          <span className="ml-2 text-[length:var(--ac-text-sm)]" style={muted}>
                            pinned <LocalWhen at={doubt.at} show="time" />
                          </span>
                        </p>
                        {doubt.boardSnapshotId && (
                          <BoardStill
                            sessionId={record.sessionId}
                            snapshotId={doubt.boardSnapshotId}
                            label="Show the board when this was pinned"
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
            </Section>
          );
        }

        const section = byKey.get(key);
        if (!section) return null;
        return (
          <Section key={key} label={section.heading}>
            {section.empty ? (
              <Empty>{section.lines[0] ?? RECAP_EMPTY[key]}</Empty>
            ) : (
              <Panel className="px-4 py-3.5">
                <ul className="flex flex-col gap-1.5">
                  {section.lines.map((line, index) => (
                    <li key={index} className="min-w-0" style={{ color: "var(--ac-ink)" }}>
                      {line}
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </Section>
        );
      })}

      <p className="text-[length:var(--ac-text-sm)]" style={muted}>
        Classes are not recorded. This page is what is kept instead: the board as it was drawn, the topics, the homework
        and the questions pinned in class.
      </p>
    </div>
  );
}
