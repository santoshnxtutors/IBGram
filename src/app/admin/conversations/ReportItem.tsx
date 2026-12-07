import type { ReactNode } from "react";

import { REPORT_REASON_LABELS } from "@/lib/student/support";

import { personName } from "../_lib/threads";
import { Timestamp } from "../_ui/marks";
import { ResolveReport } from "./[threadId]/ResolveReport";
import type { ReportRow } from "./message-reports";

const KIND_WORDS: Record<string, string> = {
  image: "A photo, with no caption.",
  file: "A file, with no caption.",
  audio: "A voice note.",
  meet: "A class card, with no note.",
};

/**
 * What the reported message said.
 *
 * An unsent message is labelled as unsent rather than left blank, because a
 * blank quote under a harassment report reads as "nothing happened". Whether
 * its text survives depends on the unsend path keeping the body of a reported
 * message; when it did not, this says so instead of pretending.
 */
function excerptOf(message: { body: string; kind: string; deletedAt: Date | null }): string {
  const body = message.body.trim();
  if (body) return body;
  if (message.deletedAt) return "The text was not kept when it was unsent.";
  return KIND_WORDS[message.kind] ?? "A message with no text.";
}

/**
 * One report, drawn the same way on a conversation's page and in the queue.
 *
 * `where` is where the message sits, which only the caller knows: a transcript
 * anchor on the conversation page, the conversation's link in the queue.
 * `threadId` scopes the close button to the page it is on; the queue passes
 * null because it shows every report. The `id` is what the queue's link to a
 * conversation lands on.
 */
export function ReportItem({
  report,
  mayResolve,
  threadId,
  where,
  blocked = false,
}: {
  report: ReportRow;
  mayResolve: boolean;
  threadId: string | null;
  where?: ReactNode;
  blocked?: boolean;
}) {
  const isOpen = report.status === "open";
  return (
    <li id={`report-${report.id}`} style={{ padding: "10px 12px", borderTop: "1px solid var(--ac-line)" }}>
      <p style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "8px" }}>
        <span
          style={{
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            color: isOpen ? "var(--ac-danger)" : "var(--ac-ink-3)",
          }}
        >
          {isOpen ? "Open" : report.status === "actioned" ? "Actioned" : "Dismissed"}
        </span>
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink)" }}>
          {REPORT_REASON_LABELS[report.reason as keyof typeof REPORT_REASON_LABELS] ?? report.reason}
        </span>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          reported by {personName(report.reporter)} · <Timestamp value={report.createdAt} />
        </span>
        {blocked && (
          <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-warn)" }}>
            {personName(report.reporter)} blocked {personName(report.message.sender)}
          </span>
        )}
      </p>
      <blockquote
        style={{
          marginTop: "6px",
          padding: "6px 10px",
          borderLeft: "3px solid var(--ac-line-strong)",
          background: "var(--ac-surface-2)",
          fontSize: "var(--ac-text-sm)",
          whiteSpace: "pre-wrap",
          color: "var(--ac-ink)",
        }}
      >
        <span style={{ display: "block", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {personName(report.message.sender)}
          {report.message.deletedAt ? " · unsent by the sender" : ""}
          {where && (
            <>
              {" · "}
              {where}
            </>
          )}
        </span>
        {excerptOf(report.message)}
      </blockquote>
      {report.note && (
        <p style={{ marginTop: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          Their words: “{report.note}”
        </p>
      )}
      {isOpen ? (
        mayResolve ? (
          <ResolveReport reportId={report.id} threadId={threadId} />
        ) : (
          <p style={{ marginTop: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Closing a report needs the “Send messages” capability, which you do not hold.
          </p>
        )
      ) : (
        <p style={{ marginTop: "6px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
          Closed <Timestamp value={report.resolvedAt} />: {report.resolution}
        </p>
      )}
    </li>
  );
}
