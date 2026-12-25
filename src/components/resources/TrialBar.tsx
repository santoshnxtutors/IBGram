import type { TrialSummary } from "@/lib/resources/trial";

/**
 * A paid trial's counter on its course page: how much of its share is opened.
 * The server enforces the limits (trial-gate.ts); this only reports them.
 */
export function TrialBar({ summary, href, paper3 }: { summary: TrialSummary; href: string; paper3: boolean }) {
  const { limits } = summary;
  const parts = [
    `${summary.today} of ${limits.perDay} today`,
    `${limits.perTopic} per topic`,
    `solutions ${summary.solutions} of ${limits.maxSolutions}`,
    `mock papers ${summary.mocks} of ${limits.mocks}`,
    ...(paper3 ? [`Paper 3 ${summary.p3} of ${limits.p3}`] : []),
  ];
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--ac-radius)] px-4 py-2.5 text-[14px] [html[data-ibg-focus]_&]:hidden"
      style={summary.near ? { background: "var(--ac-warn-50)", color: "var(--ac-warn)" } : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
    >
      <span className="font-bold" style={{ color: summary.near ? undefined : "var(--ac-ink)" }}>
        Trial: {summary.questions} of {limits.maxQuestions} questions opened
      </span>
      <span>{parts.join(" · ")}</span>
      <a href={href} className="ml-auto font-semibold underline underline-offset-2">
        Unlock the full course
      </a>
    </div>
  );
}

/** Printing and saving as PDF are off during a trial: the printed page is blank but for this line. The watermark is untouched. */
export function TrialNoPrint() {
  return (
    <style>{`@media print {
  body { display: none !important; }
  html::after { content: "Printing and PDF download are off during the 7-day trial."; display: block; padding: 2rem; font: 16px sans-serif; }
}`}</style>
  );
}
