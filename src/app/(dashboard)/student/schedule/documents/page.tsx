import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { EmptyInvite, NotMigrated, PageTitle, Panel, Section, studentButton, Timestamp } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { loadStudentIaEe } from "@/lib/student/iaee";

export const metadata: Metadata = { title: "IA / EE documents" };
export const dynamic = "force-dynamic";

const BASE = "/student/schedule/documents/";

/**
 * "IA" or "EE" when the title says which. A document has no type of its own,
 * so a title that names neither gets no chip rather than a guessed one.
 */
function kindOf(title: string): "IA" | "EE" | null {
  if (/\bEE\b/.test(title) || /extended essay/i.test(title)) return "EE";
  if (/\bIA\b/.test(title) || /internal assessment/i.test(title)) return "IA";
  return null;
}

/**
 * The IA / EE drafts a student writes with their tutor, readable between
 * lessons — the same documents the Studio opens in class. Read-only: the tutor
 * edits from their roster, the student in class. Whose documents comes from the
 * session, never from the URL; `?doc=` only picks one of their own.
 */
export default async function StudentIaEePage({ searchParams }: { searchParams: Promise<{ doc?: string }> }) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const { doc } = await searchParams;
  const view = await loadStudentIaEe(user.id, typeof doc === "string" ? doc : null);

  const back = (
    <Link href="/student/schedule/" {...studentButton("ghost")}>
      <ArrowLeft className="size-4" aria-hidden /> Classes
    </Link>
  );

  if (view === "not-migrated") {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="IA / EE documents" actions={back} />
        <NotMigrated what="IA / EE documents" />
      </div>
    );
  }

  const open = view.open;

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="IA / EE documents"
        lede="Read your drafts between lessons. Every version your tutor saves is kept."
        actions={back}
      />

      <Section label="Your documents" count={view.documents.length}>
        {view.documents.length === 0 ? (
          <EmptyInvite
            title="No IA / EE documents yet"
            action={
              <Link href="/student/messages" {...studentButton("ghost")}>
                Message a tutor
              </Link>
            }
          >
            When you and your tutor start an IA or EE draft in class, it appears here.
          </EmptyInvite>
        ) : (
          <ul aria-label="Your IA / EE documents" className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {view.documents.map((item) => {
              const current = open?.id === item.id;
              const kind = kindOf(item.title);
              return (
                <li key={item.id} className="min-w-0">
                  <Link
                    href={`${BASE}?doc=${encodeURIComponent(item.id)}`}
                    aria-current={current ? "page" : undefined}
                    className="st-card st-card-link flex h-full min-w-0 flex-col gap-2 p-4"
                    style={
                      current
                        ? { borderColor: "var(--ac-navy-500)", boxShadow: "inset 0 0 0 1px var(--ac-navy-500), var(--st-shadow-1)" }
                        : undefined
                    }
                  >
                    <span className="flex min-w-0 items-start justify-between gap-3">
                      <span className="min-w-0 break-words font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {item.title || "Untitled document"}
                      </span>
                      {kind && (
                        <span
                          className="inline-flex h-7 shrink-0 items-center rounded-full px-3 text-[0.8125rem] font-bold"
                          style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
                        >
                          {kind}
                        </span>
                      )}
                    </span>
                    <span className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      With {item.tutorName} · last revised <Timestamp value={item.updatedAt} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {open && (
        <div className="grid min-w-0 gap-7 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <Section id="draft" label={open.title || "Untitled document"}>
            <Panel className="px-5 py-6 sm:px-8 sm:py-8">
              <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                Draft with {open.tutorName}. Read-only here: you and your tutor edit it together in class.
              </p>
              {open.text.trim() ? (
                <div
                  className="mt-5 max-w-[68ch] whitespace-pre-wrap break-words text-[1.125rem] leading-[1.75]"
                  style={{ color: "var(--ac-ink)" }}
                >
                  {open.text}
                </div>
              ) : (
                <p className="mt-5" style={{ color: "var(--ac-ink-2)" }}>
                  Nothing written yet.
                </p>
              )}
            </Panel>
          </Section>

          <Section id="history" label="Saved versions" count={open.revisions.length}>
            {open.revisions.length === 0 ? (
              <Panel className="p-4">
                <p style={{ color: "var(--ac-ink-2)" }}>No saved versions yet.</p>
              </Panel>
            ) : (
              <Panel>
                <ol aria-label="Saved versions, newest first" className="divide-y divide-[var(--ac-line)]">
                  {open.revisions.map((rev) => (
                    <li key={rev.id} className="px-4 py-3">
                      <span
                        className="ac-num block text-[length:var(--ac-text-xs)] font-semibold"
                        style={{ color: "var(--ac-ink-3)" }}
                      >
                        {rev.author} · <Timestamp value={rev.createdAt} />
                      </span>
                      <span
                        className="mt-1 line-clamp-3 block break-words text-[length:var(--ac-text-sm)]"
                        style={{ color: "var(--ac-ink-2)" }}
                      >
                        {rev.preview || "Nothing written in this version."}
                      </span>
                    </li>
                  ))}
                </ol>
              </Panel>
            )}
          </Section>
        </div>
      )}
    </div>
  );
}
