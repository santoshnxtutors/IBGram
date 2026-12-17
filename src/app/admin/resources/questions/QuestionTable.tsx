"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { AC_MENU, SearchSelect, type Option } from "@/components/ui/search-select";
import { MIN_NOTE, MOVES, type Move, type QuestionStatus } from "@/lib/resources/review";

import { Message, StatusPill, button, input, primary, secondary } from "../ui";

import { bulkMoveAction, createQuestionAction } from "./actions";

export type QuestionRow = {
  id: string;
  code: string;
  product: string;
  where: string;
  criteria: string;
  status: QuestionStatus;
  reports: number;
  updated: string;
};

const fmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

export function QuestionTable({ rows, moves }: { rows: QuestionRow[]; moves: Move[] }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [move, setMove] = useState<Move | "">("");
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const all = rows.length > 0 && picked.size === rows.length;
  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const needsNote = move !== "" && MOVES[move].reason;

  function apply() {
    if (!move) return;
    setMessage(null);
    start(async () => {
      const result = await bulkMoveAction({ ids: [...picked], move, note });
      if (!result.ok) return setMessage({ tone: "error", text: result.error });
      const refused = result.refused.length ? `\n${result.refused.length} refused:\n${result.refused.slice(0, 8).join("\n")}` : "";
      setMessage({ tone: result.refused.length ? "error" : "ok", text: `${MOVES[move].done}: ${result.moved}.${refused}` });
      setPicked(new Set());
      setNote("");
      router.refresh();
    });
  }

  if (rows.length === 0) {
    return (
      <section className="rounded-[var(--ac-radius)] border p-8 text-center" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
        <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          No questions match.
        </p>
        <p className="mt-1 text-sm" style={{ color: "var(--ac-ink-3)" }}>
          Clear a filter, or import a file on the Shelf tab, or add one below.
        </p>
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-[var(--ac-radius)] border" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: "var(--ac-line)", background: picked.size ? "var(--ac-navy-50)" : undefined }}>
        <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--ac-ink)" }}>
          {picked.size ? `${picked.size} ticked` : `${rows.length} question${rows.length === 1 ? "" : "s"}${rows.length === 400 ? " (first 400; narrow the filter)" : ""}`}
        </span>
        {picked.size > 0 && (
          <>
            <select aria-label="Move the ticked questions" value={move} onChange={(e) => setMove(e.target.value as Move | "")} className={input}>
              <option value="">Choose a move</option>
              {moves.map((m) => (
                <option key={m} value={m}>
                  {MOVES[m].label}
                </option>
              ))}
            </select>
            {needsNote && (
              <input aria-label="Reason" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (the author reads it)" className={`${input} min-w-56 flex-1`} />
            )}
            <button type="button" onClick={apply} disabled={pending || !move || (needsNote && note.trim().length < MIN_NOTE)} className={button} style={primary}>
              {pending ? "Working…" : "Apply"}
            </button>
            <button type="button" onClick={() => setPicked(new Set())} className={button} style={secondary}>
              Clear
            </button>
          </>
        )}
      </div>
      {message && (
        <div className="px-4 pb-1">
          <Message tone={message.tone}>{message.text}</Message>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] text-sm">
          <thead>
            <tr className="text-left text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ac-ink-3)" }}>
              <th className="w-10 px-4 py-2.5">
                <input type="checkbox" aria-label="Tick every question" checked={all} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} />
              </th>
              <th className="px-2 py-2.5">Code</th>
              <th className="px-2 py-2.5">Resource</th>
              <th className="px-2 py-2.5">Where</th>
              <th className="px-2 py-2.5">Criteria</th>
              <th className="px-2 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Changed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t" style={{ borderColor: "var(--ac-line)" }}>
                <td className="px-4 py-2.5">
                  <input type="checkbox" aria-label={`Tick ${row.code}`} checked={picked.has(row.id)} onChange={() => toggle(row.id)} />
                </td>
                <td className="px-2 py-2.5">
                  <Link href={`/admin/resources/questions/${row.id}`} className="font-mono text-[0.8rem] font-semibold underline-offset-2 hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                    {row.code}
                  </Link>
                  {row.reports > 0 && (
                    <span className="ml-2 rounded-full px-1.5 py-px text-xs font-bold" style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}>
                      {row.reports} report{row.reports === 1 ? "" : "s"}
                    </span>
                  )}
                </td>
                <td className="px-2 py-2.5" style={{ color: "var(--ac-ink-2)" }}>
                  {row.product}
                </td>
                <td className="px-2 py-2.5" style={{ color: "var(--ac-ink-2)" }}>
                  {row.where}
                </td>
                <td className="px-2 py-2.5 font-mono text-xs" style={{ color: "var(--ac-ink-2)" }}>
                  {row.criteria || "—"}
                </td>
                <td className="px-2 py-2.5">
                  <StatusPill status={row.status} />
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                  {fmt.format(new Date(row.updated))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function NewQuestion({ products }: { products: Option[] }) {
  const router = useRouter();
  const [productId, setProductId] = useState("");
  const [code, setCode] = useState("");
  const [mode, setMode] = useState("paper");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function create() {
    setError(null);
    start(async () => {
      const result = await createQuestionAction({ productId, code, mode });
      if (!result.ok) return setError(result.error);
      router.push(`/admin/resources/questions/${result.id}`);
    });
  }

  return (
    <section className="rounded-[var(--ac-radius)] border p-4 sm:p-5" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <h2 className="text-base font-bold" style={{ color: "var(--ac-ink)" }}>
        New question
      </h2>
      <p className="mt-1 text-sm" style={{ color: "var(--ac-ink-3)" }}>
        Starts as a draft and opens in the editor. For many questions at once, import a file on the Shelf tab instead.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
        <div className="text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          <span>Resource</span>
          <SearchSelect
            label="Resource"
            value={productId}
            onChange={setProductId}
            options={products}
            placeholder="Choose a resource"
            searchPlaceholder="Search resources"
            menuClassName={AC_MENU}
            className={`${input} mt-1 flex w-full items-center justify-between gap-2 text-left`}
          />
        </div>
        <label className="grid gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          Code
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="IB-AA-SL-P1-11" className={`${input} font-mono`} />
        </label>
        <label className="grid gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          Mode
          <select value={mode} onChange={(e) => setMode(e.target.value)} className={input}>
            {["paper", "ladder", "mastery", "puzzle"].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={create} disabled={pending || !productId || !code} className={button} style={primary}>
          {pending ? "Creating…" : "Create and edit"}
        </button>
      </div>
      {error && <Message tone="error">{error}</Message>}
    </section>
  );
}
