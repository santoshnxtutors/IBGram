import React from "react";
import { liveHref } from "@/lib/seo/canonical";
import { BlogFigure, DataFigure, isDataFigureKind, isKnownFigure, type DataFigureKind } from "./Figures";

/**
 * Minimal, dependency-free Markdown renderer for admin-authored blog bodies.
 * Supports: # ## ### #### headings, paragraphs, - / * and 1. lists,
 * **bold**, *italic*, `code`, [links](url), > blockquotes, --- rules.
 * GFM pipe tables, `:::figure <name>:::` blocks for the animated inline
 * figures in ./Figures.tsx, and data figures written as
 *   :::bars <title>        (rows: label | value 0-100 | tag?)
 *   :::steps <title>       (rows: name | detail)
 *   :::stats <title>       (rows: value | label)
 *   :::timeline <title>    (rows: when | what)
 *   ...rows; a line without "|" is the figure's note
 *   :::
 * All text is rendered through React (auto-escaped), so it is XSS-safe even
 * though the content is admin-authored.
 */

type Token =
  | { type: "h1" | "h2" | "h3" | "h4"; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "quote"; text: string }
  | { type: "hr" }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "figure"; name: string; caption?: string }
  | { type: "data"; kind: DataFigureKind; title: string; rows: string[][]; note?: string }
  | { type: "p"; text: string };

function tokenize(md: string): Token[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const tokens: Token[] = [];
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length) {
      tokens.push({ type: "p", text: para.join(" ").trim() });
      para = [];
    }
  };
  const flushList = () => {
    if (list && list.items.length) tokens.push(list);
    list = null;
  };

  const isTableRow = (v: string) => /^\s*\|.*\|\s*$/.test(v);
  const splitRow = (v: string) =>
    v.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (/^####\s+/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "h4", text: line.replace(/^####\s+/, "") });
    } else if (/^###\s+/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "h3", text: line.replace(/^###\s+/, "") });
    } else if (/^##\s+/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "h2", text: line.replace(/^##\s+/, "") });
    } else if (/^#\s+/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "h1", text: line.replace(/^#\s+/, "") });
    } else if (/^:::[a-z]+\s+\S/i.test(line) && isDataFigureKind(line.slice(3).split(/\s/)[0].toLowerCase())) {
      flushPara(); flushList();
      const m = line.match(/^:::([a-z]+)\s+(.+)$/i)!;
      const rows: string[][] = [];
      let note: string | undefined;
      for (li++; li < lines.length && !/^:::\s*$/.test(lines[li].trim()); li++) {
        const v = lines[li].trim();
        if (!v) continue;
        // splitRow drops edge pipes: "| A | 40 |" would otherwise start with an empty cell and lose its label.
        if (v.includes("|")) rows.push(splitRow(v));
        else note = v;
      }
      tokens.push({ type: "data", kind: m[1].toLowerCase() as DataFigureKind, title: m[2].trim(), rows, note });
    } else if (/^:::figure\s+[a-z0-9-]+\s*(\|[^:]*)?:::\s*$/i.test(line)) {
      flushPara(); flushList();
      const m = line.match(/^:::figure\s+([a-z0-9-]+)\s*(?:\|\s*([^:]*?))?\s*:::\s*$/i);
      const name = (m?.[1] ?? "").toLowerCase();
      if (isKnownFigure(name)) tokens.push({ type: "figure", name, caption: m?.[2]?.trim() || undefined });
    } else if (
      isTableRow(line) &&
      li + 1 < lines.length &&
      /^\s*\|[\s:|-]+\|\s*$/.test(lines[li + 1])
    ) {
      flushPara(); flushList();
      const head = splitRow(line);
      const rows: string[][] = [];
      li += 2;
      while (li < lines.length && isTableRow(lines[li])) {
        const cells = splitRow(lines[li]);
        while (cells.length < head.length) cells.push("");
        rows.push(cells.slice(0, head.length));
        li++;
      }
      li--;
      tokens.push({ type: "table", head, rows });
    } else if (/^(---|\*\*\*|___)\s*$/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "hr" });
    } else if (/^>\s?/.test(line)) {
      flushPara(); flushList();
      tokens.push({ type: "quote", text: line.replace(/^>\s?/, "") });
    } else if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      if (!list || list.type !== "ul") { flushList(); list = { type: "ul", items: [] }; }
      list.items.push(line.replace(/^\s*[-*]\s+/, ""));
    } else if (/^\s*\d+\.\s+/.test(line)) {
      flushPara();
      if (!list || list.type !== "ol") { flushList(); list = { type: "ol", items: [] }; }
      list.items.push(line.replace(/^\s*\d+\.\s+/, ""));
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return tokens;
}

/** Anchor id for a heading, shared with the table of contents on the post page. */
export function headingId(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Render inline markdown (**bold**, *italic*, `code`, [links](url)) to React nodes. */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Split on tokens while keeping them: links, bold, italic, code.
  const pattern = /(\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const parts = text.split(pattern);
  parts.forEach((part, i) => {
    if (!part) return;
    const key = `${keyPrefix}-${i}`;
    let m: RegExpMatchArray | null;
    if ((m = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/))) {
      // A post body can still link a URL that has since been folded into another.
      const href = liveHref(m[2]);
      const safe = /^(https?:\/\/|\/|mailto:|tel:)/i.test(href) ? href : "#";
      nodes.push(
        <a
          key={key}
          href={safe}
          className="font-semibold text-primary underline underline-offset-2 hover:text-primary/80"
          {...(safe.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        >
          {m[1]}
        </a>,
      );
    } else if ((m = part.match(/^\*\*([^*]+)\*\*$/))) {
      // The inner text holds no "*", so this recursion only finds links and code: **[a](/x/)** stays a link.
      nodes.push(<strong key={key} className="font-bold text-foreground">{renderInline(m[1], key)}</strong>);
    } else if ((m = part.match(/^\*([^*]+)\*$/))) {
      nodes.push(<em key={key}>{renderInline(m[1], key)}</em>);
    } else if ((m = part.match(/^`([^`]+)`$/))) {
      nodes.push(
        <code key={key} className="rounded bg-muted/40 px-1.5 py-0.5 text-sm font-medium text-foreground">
          {m[1]}
        </code>,
      );
    } else {
      nodes.push(<React.Fragment key={key}>{part}</React.Fragment>);
    }
  });
  return nodes;
}

export function Markdown({ content, className }: { content: string; className?: string }) {
  const tokens = tokenize(content);
  return (
    <div className={className}>
      {tokens.map((tok, i) => {
        const k = `tok-${i}`;
        switch (tok.type) {
          // A "#" heading renders as an h2, not an h1: the post page already puts the
          // title in the page's one h1, and posts written with "#" per section shipped
          // up to 39 h1s each, which leaves a crawler no document outline to read. The
          // styling is unchanged, and it gains the anchor id the table of contents needs.
          case "h1":
            return (
              <h2 key={k} id={headingId(tok.text)} className="mt-10 scroll-mt-24 mb-5 text-3xl font-black tracking-tight text-foreground md:text-4xl">
                {renderInline(tok.text, k)}
              </h2>
            );
          case "h2":
            return (
              <h2 key={k} id={headingId(tok.text)} className="mt-10 scroll-mt-24 mb-4 text-2xl font-black tracking-tight text-foreground md:text-3xl">
                {renderInline(tok.text, k)}
              </h2>
            );
          case "h3":
            return (
              <h3 key={k} id={headingId(tok.text)} className="mt-8 scroll-mt-24 mb-3 text-xl font-black tracking-tight text-foreground md:text-2xl">
                {renderInline(tok.text, k)}
              </h3>
            );
          case "h4":
            return (
              <h4 key={k} className="mt-6 mb-2 text-lg font-bold text-foreground">
                {renderInline(tok.text, k)}
              </h4>
            );
          case "ul":
            return (
              <ul key={k} className="my-5 ml-1 space-y-2">
                {tok.items.map((it, j) => (
                  <li key={`${k}-${j}`} className="flex gap-3 text-base leading-relaxed text-muted-foreground">
                    <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-primary" />
                    <span>{renderInline(it, `${k}-${j}`)}</span>
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={k} className="my-5 ml-1 space-y-2">
                {tok.items.map((it, j) => (
                  <li key={`${k}-${j}`} className="flex gap-3 text-base leading-relaxed text-muted-foreground">
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-xs font-black text-primary">
                      {j + 1}
                    </span>
                    <span>{renderInline(it, `${k}-${j}`)}</span>
                  </li>
                ))}
              </ol>
            );
          case "quote":
            return (
              <blockquote key={k} className="my-6 border-l-4 border-primary/40 bg-muted/20 py-3 pl-5 pr-4 text-base italic leading-relaxed text-foreground/90">
                {renderInline(tok.text, k)}
              </blockquote>
            );
          case "figure":
            return <BlogFigure key={k} name={tok.name} caption={tok.caption} />;
          case "data":
            return <DataFigure key={k} kind={tok.kind} title={tok.title} rows={tok.rows} note={tok.note} />;
          case "table":
            return (
              <div key={k} className="my-7 overflow-x-auto rounded-2xl border border-border/60">
                <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
                  <thead>
                    <tr className="bg-muted/30">
                      {tok.head.map((h, j) => (
                        <th
                          key={`${k}-h-${j}`}
                          scope="col"
                          className="border-b border-border/60 px-4 py-3 text-xs font-black uppercase tracking-[0.12em] text-foreground"
                        >
                          {renderInline(h, `${k}-h-${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tok.rows.map((row, ri) => (
                      <tr key={`${k}-r-${ri}`} className="border-b border-border/40 last:border-0 even:bg-muted/10">
                        {row.map((c, ci) => (
                          <td
                            key={`${k}-r-${ri}-${ci}`}
                            className="px-4 py-3 align-top font-medium leading-relaxed text-muted-foreground"
                          >
                            {renderInline(c, `${k}-r-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={k} className="my-8 border-border/50" />;
          case "p":
          default:
            return (
              <p key={k} className="my-4 text-base leading-[1.85] text-muted-foreground md:text-lg">
                {renderInline((tok as { text: string }).text, k)}
              </p>
            );
        }
      })}
    </div>
  );
}
