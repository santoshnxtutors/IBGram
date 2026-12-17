"use client";

import Link from "next/link";

import { ReportItem, type OpenReport } from "../questions/[id]/QuestionEditor";

export function ReportList({ reports }: { reports: (OpenReport & { questionId: string; code: string; product: string })[] }) {
  return (
    <ul className="grid gap-3 rounded-[var(--ac-radius)] border p-4" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      {reports.map((report) => (
        <ReportItem
          key={report.id}
          report={report}
          extra={
            <p className="mt-1 text-sm">
              <Link href={`/admin/resources/questions/${report.questionId}`} className="font-mono text-[0.8rem] font-semibold hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                {report.code}
              </Link>
              <span style={{ color: "var(--ac-ink-3)" }}> · {report.product}</span>
            </p>
          }
        />
      ))}
    </ul>
  );
}
