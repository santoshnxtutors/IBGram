import Link from "next/link";
import type { ComponentType } from "react";
import { BookOpenCheck, FileStack, FolderOpen, MessageSquare, Target, Timer } from "lucide-react";

import { PageTitle, Section, studentButton } from "@/components/student";

/**
 * Resources — the study library, announced before it exists.
 *
 * Test papers, mock exams, AI practice tests and revision notes are being
 * built. Until they are, this page says plainly what is coming and points at
 * what already works: the files tutors share (on Classes) and asking a tutor
 * directly. Static on purpose — no data, no form, nothing to break.
 */

type Upcoming = {
  title: string;
  body: string;
  icon: ComponentType<{ className?: string }>;
};

const UPCOMING: Upcoming[] = [
  {
    title: "Test papers",
    body: "Exam-style papers for every subject and level, sorted by topic, with full mark schemes so you can check your own work.",
    icon: FileStack,
  },
  {
    title: "Mock exams",
    body: "Complete papers sat to real exam timing. Do one before your exams and the real thing will feel familiar.",
    icon: Timer,
  },
  {
    title: "AI practice tests",
    body: "Short tests that adjust to you: more practice where you slip, less where you are solid. Marked straight away, with feedback on every answer.",
    icon: Target,
  },
  {
    title: "Revision notes",
    body: "Clear notes and formula sheets for each topic, written to the IB and IGCSE syllabuses.",
    icon: BookOpenCheck,
  },
];

function SoonChip() {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[length:var(--ac-text-xs)] font-bold"
      style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
    >
      Coming soon
    </span>
  );
}

export default function StudentResourcesPage() {
  return (
    <div className="@container flex flex-col gap-7 sm:gap-8">
      <PageTitle
        eyebrow="Coming soon"
        title="Resources"
        lede="Practice papers, full mock exams and AI practice tests for your IB and IGCSE subjects, all in one place. We are building them now, and each one appears here as soon as it is ready."
      />

      <Section label="What is coming">
        <ul className="grid gap-4 @xl:grid-cols-2">
          {UPCOMING.map((item) => (
            <li key={item.title} className="st-card flex min-w-0 flex-col p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <span
                  aria-hidden
                  className="grid size-11 shrink-0 place-items-center rounded-[var(--ac-radius-sm)]"
                  style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-500)" }}
                >
                  <item.icon className="size-5" />
                </span>
                <SoonChip />
              </div>
              <h3 className="st-h2 mt-4">{item.title}</h3>
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                {item.body}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <Section label="In the meantime">
        <div className="grid gap-4 @xl:grid-cols-2">
          <div className="st-card flex min-w-0 flex-col p-5 sm:p-6">
            <span className="flex items-center gap-2.5 font-bold" style={{ color: "var(--ac-ink)" }}>
              <FolderOpen aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
              Files from your tutors
            </span>
            <p className="mt-1.5 flex-1" style={{ color: "var(--ac-ink-2)" }}>
              Worksheets, notes and recordings your tutors share are already waiting for you on Classes.
            </p>
            <Link href="/student/schedule/#resources" {...studentButton("ghost", "mt-4 self-start")}>
              Open shared files
            </Link>
          </div>
          <div className="st-card flex min-w-0 flex-col p-5 sm:p-6">
            <span className="flex items-center gap-2.5 font-bold" style={{ color: "var(--ac-ink)" }}>
              <MessageSquare aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
              Need practice on a topic now?
            </span>
            <p className="mt-1.5 flex-1" style={{ color: "var(--ac-ink-2)" }}>
              Ask your tutor. They can set you questions or share a paper today.
            </p>
            <Link href="/student/messages" {...studentButton("ghost", "mt-4 self-start")}>
              Message a tutor
            </Link>
          </div>
        </div>
      </Section>
    </div>
  );
}
