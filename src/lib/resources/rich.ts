import katex from "katex";

import { DIAGRAM_LIMITS, readDiagram, renderDiagram, replaceDiagrams, type DiagramBlock } from "./diagram";

/**
 * Question text to HTML, on the server: `$…$` inline maths, `$$…$$` display
 * maths, `**bold**`, `*italic*`, "- " lists, "1. " lists, pipe tables, blank-line
 * paragraphs, and ```diagram blocks (JSON drawn as SVG by `./diagram`).
 * `\$` is a literal dollar sign (money questions).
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

const ITALIC = /(^|[^\w*\\)\]])\*(?![\s*(])([^*\n]+?)(?<![\s\\(+\-/^])\*(?![\w*(])/g;

function prose(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replaceAll(EMPHASIS_GAP, "")
    .replaceAll(STRONG_OPEN, "<strong>")
    .replaceAll(STRONG_CLOSE, "</strong>")
    .replaceAll(EM_OPEN, "<em>")
    .replaceAll(EM_CLOSE, "</em>")
    .replaceAll(DOLLAR, "$");
}

const EM_OPEN = "\u0001";
const EM_CLOSE = "\u0002";
const STRONG_OPEN = "\u0004";
const STRONG_CLOSE = "\u0005";
const EMPHASIS_GAP = "\u0006";
const BOLD = /\*\*(?=\S)(.+?)(?<=\S)\*\*/g;

/**
 * `**bold**` and `*italic*` (a species name, a quoted claim, "**Case $a = 0$.**") become marker characters,
 * found with the maths masked out so the emphasis may hold maths. "2 * 3" (spaced) and "a*b" stay as typed.
 */
function markEmphasis(source: string): string {
  const masked = source.replace(MATH, (m) => "\u0003".repeat(m.length)).split("");
  // UTF-16 units, so the indices match the regex's.
  const chars = source.split("");
  for (const m of masked.join("").matchAll(BOLD)) {
    const open = m.index ?? 0;
    const close = open + 2 + m[1].length;
    chars[open] = STRONG_OPEN;
    chars[close] = STRONG_CLOSE;
    chars[open + 1] = chars[close + 1] = EMPHASIS_GAP;
    masked[open] = masked[open + 1] = masked[close] = masked[close + 1] = "\u0003";
  }
  for (const m of masked.join("").matchAll(ITALIC)) {
    const open = (m.index ?? 0) + m[1].length;
    const close = open + 1 + m[2].length;
    chars[open] = EM_OPEN;
    chars[close] = EM_CLOSE;
  }
  return chars.join("");
}

/**
 * A line may break between a formula and the full stop, comma or quotation mark that touches it. A short formula
 * keeps its marks; a long one (in characters of TeX) has to stay free to break.
 */
const KEEP_MAX = 24;
const OPENS = /["(]+$/;
const CLOSES = /^[.,;:?!)"]+/;

/** One line: maths, bold and italics, no block structure. */
export function renderInline(text: string): string {
  const source = markEmphasis(text.replace(/\\\$/g, DOLLAR));
  let out = "";
  let at = 0;
  for (const match of source.matchAll(MATH)) {
    const before = source.slice(at, match.index);
    at = (match.index ?? 0) + match[0].length;
    if (match[1] !== undefined || match[2].length > KEEP_MAX) {
      out += prose(before) + tex(match[1] ?? match[2], match[1] !== undefined);
      continue;
    }
    const open = before.match(OPENS)?.[0] ?? "";
    const close = source.slice(at).match(CLOSES)?.[0] ?? "";
    const kept = escapeHtml(open) + tex(match[2], false) + escapeHtml(close);
    out += prose(before.slice(0, before.length - open.length)) + (open || close ? `<span class="rs-keep">${kept}</span>` : kept);
    at += close.length;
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

const FIGURE = "\u0001";
const SLOT = /^\u0001(\d+)\u0001$/;

/**
 * Drawn diagrams by block text. Questions are drawn on every bank, rung and mock
 * load, and the same few hundred diagrams come back again and again.
 */
const drawn = new Map<string, string>();
const DRAWN_MAX = 500;

/** A diagram block as HTML; a broken one is a short note, never a thrown error. */
function figure(block: DiagramBlock): string {
  const key = `${block.closed ? "1" : "0"}${block.body}`;
  const hit = drawn.get(key);
  if (hit !== undefined) return hit;
  const html = drawFigure(block);
  if (drawn.size >= DRAWN_MAX) drawn.delete(drawn.keys().next().value as string);
  drawn.set(key, html);
  return html;
}

function drawFigure(block: DiagramBlock): string {
  const read = block.closed ? readDiagram(block.body) : { errors: ["no closing ``` line"] };
  let svg = "";
  let problem = "errors" in read ? read.errors[0] : "";
  if ("spec" in read) {
    try {
      svg = renderDiagram(read.spec);
    } catch (error) {
      problem = error instanceof Error ? error.message : "it will not draw";
    }
  }
  if (!svg || !("spec" in read)) {
    return `<div class="rs-diagram rs-diagram-error"><p>Diagram could not be drawn: ${escapeHtml(problem.slice(0, 160))}</p></div>`;
  }
  const caption = read.spec.caption?.trim() ? `<p class="rs-diagram-caption">${escapeHtml(read.spec.caption.trim())}</p>` : "";
  return `<div class="rs-diagram rs-diagram-${read.spec.width ?? "medium"}">${svg}${caption}</div>`;
}

/** Paragraphs, lists, tables and diagrams. */
export function renderRich(text: string): string {
  // Diagrams first: their JSON may hold blank lines, and none of it is prose.
  const figures: string[] = [];
  const source = replaceDiagrams(text.replace(/\r\n/g, "\n").replaceAll(FIGURE, ""), (block, i) => {
    figures.push(
      i < DIAGRAM_LIMITS.perText
        ? figure(block)
        : `<div class="rs-diagram rs-diagram-error"><p>Diagram could not be drawn: more than ${DIAGRAM_LIMITS.perText} diagrams in one text</p></div>`,
    );
    return `\n\n${FIGURE}${figures.length - 1}${FIGURE}\n\n`;
  });
  return source
    .trim()
    .split(/\n{2,}/)
    .map((block) => {
      const slot = SLOT.exec(block.trim());
      if (slot) return figures[Number(slot[1])];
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
  return replaceDiagrams(text, (block) => {
    const read = block.closed ? readDiagram(block.body) : null;
    return read && "spec" in read ? ` Diagram: ${read.spec.alt} ` : " ";
  })
    .replace(/\\\$/g, DOLLAR)
    .replace(/\$\$?([^$]+?)\$\$?/g, "$1")
    .replace(/\\(?:frac)\{([^}]*)\}\{([^}]*)\}/g, "$1/$2")
    .replace(/\\(?:left|right|displaystyle|,|;|!|quad)/g, "")
    .replace(/\\(?:times|cdot)/g, "×")
    .replace(/\\le(?:q)?\b/g, "≤")
    .replace(/\\ge(?:q)?\b/g, "≥")
    .replace(/[{}]/g, "")
    .replace(/\*\*/g, "")
    .replace(ITALIC, "$1$2")
    .replaceAll(DOLLAR, "$")
    .replace(/\s+/g, " ")
    .trim();
}

/** LaTeX that will not render, and unbalanced dollars, for the importer. Diagram blocks are checked by `diagramErrors`. */
export function texErrors(text: string): string[] {
  const errors: string[] = [];
  const source = replaceDiagrams(text, () => "").replace(/\\\$/g, DOLLAR);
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
