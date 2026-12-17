import katex from "katex";

/**
 * Question text to HTML, on the server: `$…$` inline maths, `$$…$$` display
 * maths, `**bold**`, "- " lists, "1. " lists, pipe tables, blank-line
 * paragraphs. `\$` is a literal dollar sign (money questions).
 *
 * KaTeX runs here, never in the browser, so the maths costs the reader no
 * JavaScript; its MathML output is what a screen reader announces. Everything
 * that is not maths is escaped. Not marked server-only only so the importer's
 * CLI can use `texErrors`; only server code imports it.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const DOLLAR = "\u0000";
const MATH = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

function tex(source: string, displayMode: boolean): string {
  return katex.renderToString(source, {
    displayMode,
    throwOnError: false,
    output: "htmlAndMathml",
    strict: "ignore",
    trust: false,
  });
}

function prose(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replaceAll(DOLLAR, "$");
}

/** One line: maths and bold, no block structure. */
export function renderInline(text: string): string {
  const source = text.replace(/\\\$/g, DOLLAR);
  let out = "";
  let at = 0;
  for (const match of source.matchAll(MATH)) {
    out += prose(source.slice(at, match.index));
    out += match[1] !== undefined ? tex(match[1], true) : tex(match[2], false);
    at = (match.index ?? 0) + match[0].length;
  }
  return out + prose(source.slice(at));
}

function table(lines: string[]): string {
  const rows = lines
    .filter((line) => !/^\|[\s:|-]+\|$/.test(line.trim()))
    .map((line) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim()));
  const [head, ...body] = rows;
  const cells = (row: string[], tag: "th" | "td") => row.map((cell) => `<${tag}>${renderInline(cell)}</${tag}>`).join("");
  return `<div class="rs-table"><table><thead><tr>${cells(head, "th")}</tr></thead><tbody>${body
    .map((row) => `<tr>${cells(row, "td")}</tr>`)
    .join("")}</tbody></table></div>`;
}

/** Paragraphs, lists and tables. */
export function renderRich(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n").filter((line) => line.trim());
      if (lines.length === 0) return "";
      if (lines.every((line) => /^\s*\|.*\|\s*$/.test(line))) return table(lines);
      if (lines.every((line) => /^\s*[-•]\s+/.test(line))) {
        return `<ul>${lines.map((line) => `<li>${renderInline(line.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      if (lines.every((line) => /^\s*\d+[.)]\s+/.test(line))) {
        return `<ol>${lines.map((line) => `<li>${renderInline(line.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`;
      }
      return `<p>${lines.map(renderInline).join("<br>")}</p>`;
    })
    .join("");
}

/** Plain text for meta tags and JSON-LD: maths kept as written, markup dropped. */
export function plainText(text: string): string {
  return text
    .replace(/\\\$/g, DOLLAR)
    .replace(/\$\$?([^$]+?)\$\$?/g, "$1")
    .replace(/\\(?:frac)\{([^}]*)\}\{([^}]*)\}/g, "$1/$2")
    .replace(/\\(?:left|right|displaystyle|,|;|!|quad)/g, "")
    .replace(/\\(?:times|cdot)/g, "×")
    .replace(/\\le(?:q)?\b/g, "≤")
    .replace(/\\ge(?:q)?\b/g, "≥")
    .replace(/[{}]/g, "")
    .replace(/\*\*/g, "")
    .replaceAll(DOLLAR, "$")
    .replace(/\s+/g, " ")
    .trim();
}

/** LaTeX that will not render, and unbalanced dollars, for the importer. */
export function texErrors(text: string): string[] {
  const errors: string[] = [];
  const source = text.replace(/\\\$/g, DOLLAR);
  const stripped = source.replace(MATH, "");
  if (stripped.includes("$")) errors.push(`Unbalanced $ in: ${text.slice(0, 80)}`);
  for (const match of source.matchAll(MATH)) {
    const body = match[1] ?? match[2];
    try {
      katex.renderToString(body, { throwOnError: true, strict: "ignore", displayMode: match[1] !== undefined });
    } catch (error) {
      errors.push(`LaTeX "${body.slice(0, 60)}": ${error instanceof Error ? error.message.slice(0, 120) : "will not render"}`);
    }
  }
  return errors;
}
