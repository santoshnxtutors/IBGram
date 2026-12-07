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
        lede="Read your drafts between lessons. Your tutor keeps every saved version, listed under the draft."
        actions={back}
      />

      <Section label={`Documents · ${view.documents.length}`}>
        {view.documents.length === 0 ? (
          <EmptyInvite title="No IA / EE documents yet">
            When you and your tutor start an IA or EE draft in class, it appears here.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul aria-label="Your IA / EE documents">
              {view.documents.map((item, index) => (
                <li
                  key={item.id}
                  className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5 ${index > 0 ? "border-t" : ""}`}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <Link
                    href={`${BASE}?doc=${encodeURIComponent(item.id)}`}
                    aria-current={open?.id === item.id ? "page" : undefined}
                    className="min-w-0 max-w-full truncate font-semibold"
                    style={{ color: open?.id === item.id ? "var(--ac-ink)" : "var(--ac-azure-600)" }}
                  >
                    {item.title || "Untitled document"}
                  </Link>
                  <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                    With {item.tutorName} · updated <Timestamp value={item.updatedAt} />
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      {open && (
        <Section label={`Draft · ${open.title || "Untitled document"}`}>
          <Panel className="px-4 py-4">
            {open.text.trim() ? (
              <div
                className="whitespace-pre-wrap break-words leading-relaxed"
                style={{ color: "var(--ac-ink)" }}
              >
                {open.text}
              </div>
            ) : (
              <p style={{ color: "var(--ac-ink-2)" }}>Nothing written yet.</p>
            )}
          </Panel>
        </Section>
      )}

      {open && (
        <Section label={`History · ${open.revisions.length}`}>
          {open.revisions.length === 0 ? (
            <p style={{ color: "var(--ac-ink-2)" }}>No saved versions yet.</p>
          ) : (
            <Panel>
              <ol aria-label="Saved versions, newest first">
                {open.revisions.map((rev, index) => (
                  <li
                    key={rev.id}
                    className={`px-4 py-3 ${index > 0 ? "border-t" : ""}`}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      {rev.author} · <Timestamp value={rev.createdAt} />
                    </span>
                    <span className="mt-0.5 block break-words text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      {rev.preview || "(empty)"}
                    </span>
                  </li>
                ))}
              </ol>
            </Panel>
          )}
        </Section>
      )}
    </div>
  );
}
