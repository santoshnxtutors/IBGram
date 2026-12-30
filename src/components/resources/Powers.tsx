import type { ReactNode } from "react";

/** After ^ or _: a bracket (one bracket inside it is fine), or a sign and one number or letter. */
const RAISED = /([\^_])(?:\(((?:[^()]|\([^()]*\))+)\)|([-−]?(?:\d+|\p{L})))/gu;

/**
 * Plain course titles with their powers raised: "Differentiating ax^n", "log_a x", "e^(x ln a)".
 * Topic and skill names are plain text, not LaTeX, so this runs in the browser without KaTeX.
 */
export function Powers({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(RAISED)) {
    const Tag = m[1] === "^" ? "sup" : "sub";
    out.push(
      text.slice(at, m.index),
      <Tag key={m.index} className="text-[0.72em] leading-none">
        {(m[2] ?? m[3]).replace(/^-/, "−")}
      </Tag>,
    );
    at = m.index + m[0].length;
  }
  return (
    <>
      {out}
      {text.slice(at)}
    </>
  );
}
