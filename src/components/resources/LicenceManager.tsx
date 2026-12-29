"use client";

import { useState, useTransition } from "react";
import { Check, Copy, Loader2, MailPlus, MessageCircle, Search, UserPlus, X } from "lucide-react";

import { inviteAction, removeAction, resendInviteAction, whatsAppInviteAction } from "@/app/licences/actions";
import type { LearnerRow } from "@/lib/resources/licenses";

import { CRITERION_COLOUR, CRITERION_TINT, Panel, button } from "./suite/parts";

/**
 * The teacher's side of a licence: add learners by email, copy each private
 * join link, remove a learner, and read everyone's progress at a glance.
 */

const ago = (iso: string | null) => {
  if (!iso) return "Not yet";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 30 ? `${days} days ago` : new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

export function LicenceManager({ licenseId, seats, learners, ended, ownSeat }: { licenseId: string; seats: number; learners: LearnerRow[]; ended: boolean; ownSeat: boolean }) {
  const [raw, setRaw] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const free = seats - learners.length;

  const link = (token: string) => `${window.location.origin}/join/${token}/`;

  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    } catch {
      setNote({ ok: false, text: "Your browser blocked copying. Select the link and copy it yourself." });
    }
  }

  function invite() {
    setNote(null);
    start(async () => {
      const result = await inviteAction(licenseId, raw);
      if (!result.ok) return setNote({ ok: false, text: result.error });
      setRaw("");
      setNote({
        ok: true,
        text:
          `${result.invited} learner${result.invited === 1 ? "" : "s"} added. ` +
          (result.emailed === result.invited
            ? "Each one has been emailed their private join link."
            : `${result.emailed} emailed; for the rest, copy the link or WhatsApp message below.`) +
          (result.skipped ? ` ${result.skipped} already on the licence.` : ""),
      });
    });
  }

  function resend(row: LearnerRow) {
    setNote(null);
    start(async () => {
      const result = await resendInviteAction(licenseId, row.seatId);
      setNote(result.ok ? { ok: true, text: `A new link is on its way to ${row.email}. The old one no longer works.` } : { ok: false, text: result.error });
    });
  }

  async function whatsApp(row: LearnerRow) {
    const text = await whatsAppInviteAction(row.seatId).catch(() => null);
    if (!text) return setNote({ ok: false, text: "That link has expired. Press Resend to make a new one." });
    copy(`wa-${row.seatId}`, text);
  }

  function remove(row: LearnerRow) {
    if (!window.confirm(`Remove ${row.name ?? row.email}? Their access ends now and the login is free for someone else.`)) return;
    start(async () => {
      const result = await removeAction(licenseId, row.seatId);
      setNote(result.ok ? { ok: true, text: `${row.email} removed.` } : { ok: false, text: result.error });
    });
  }

  const waiting = learners.filter((l) => l.status === "invited" && l.token);
  const shown = learners.filter((l) => !filter || `${l.name ?? ""} ${l.email}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="flex flex-col gap-6">
      <Panel className="p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[1.05rem] font-extrabold">Add learners</h2>
          <p className="text-[13px] font-semibold text-[#5b6b86]">
            {free > 0 ? `${free} of ${seats} logins free` : "Every login is in use. Remove a learner to add another."}
            {ownSeat ? " · your own login is one of the group's" : ""}
          </p>
        </div>
        <label htmlFor="emails" className="mt-3 block text-[13px] font-semibold text-[#41506b]">
          Email addresses, one per line or separated by commas. Each learner joins with the email you type here.
        </label>
        <textarea
          id="emails"
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          rows={3}
          disabled={ended || free <= 0}
          placeholder={"aarav@example.com\nmira@example.com"}
          className="mt-2 w-full rounded-xl border border-[#cbd5e3] bg-white px-3.5 py-2.5 font-mono text-[13px] outline-none focus:border-[#1c47a8] disabled:bg-[#f4f7fb]"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={invite} disabled={pending || !raw.trim() || ended || free <= 0} className={button.glass}>
            {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <UserPlus aria-hidden className="size-4" />}
            Add learners
          </button>
          {waiting.length > 1 && (
            <button type="button" onClick={() => copy("all", waiting.map((w) => `${w.email}: ${link(w.token!)}`).join("\n"))} className={button.quiet}>
              {copied === "all" ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              Copy all {waiting.length} join links
            </button>
          )}
        </div>
        {note && (
          <p role={note.ok ? "status" : "alert"} className={`mt-3 rounded-lg px-3 py-2 text-[13px] font-semibold ${note.ok ? "bg-[#e8f5ee] text-[#11663d]" : "bg-[#fdecec] text-[#a32020]"}`}>
            {note.text}
          </p>
        )}
      </Panel>

      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e3eaf3] px-5 py-4">
          <h2 className="text-[1.05rem] font-extrabold">
            Learners <span className="font-semibold text-[#5b6b86]">· {learners.length}</span>
          </h2>
          {learners.length > 8 && (
            <label className="flex h-9 items-center gap-2 rounded-lg border border-[#cbd5e3] bg-white px-3">
              <Search aria-hidden className="size-4 text-[#5b6b86]" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a learner" aria-label="Find a learner" className="w-40 text-sm outline-none" />
            </label>
          )}
        </div>
        {learners.length === 0 ? (
          <p className="px-5 py-10 text-center text-[#5b6b86]">No learners yet. Add their emails above.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-[14px]">
              <thead className="bg-[#f8fafd] text-[11px] font-bold uppercase tracking-[0.08em] text-[#5b6b86]">
                <tr>
                  <th className="px-5 py-2.5">Learner</th>
                  <th className="px-3 py-2.5">Last active</th>
                  <th className="px-3 py-2.5 text-right">Questions</th>
                  <th className="px-3 py-2.5 text-right">Sets & mocks</th>
                  <th className="px-3 py-2.5">Criteria (about 0–8)</th>
                  <th className="px-5 py-2.5 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef2f7]">
                {shown.map((l) => (
                  <tr key={l.seatId} className="align-middle">
                    <td className="px-5 py-3">
                      <p className="font-bold">{l.name ?? l.email}</p>
                      {l.name && <p className="text-[12px] text-[#5b6b86]">{l.email}</p>}
                      {l.status === "invited" && (() => {
                        const expired = l.linkExpired;
                        return (
                          <div className="mt-0.5 text-[12px] font-semibold">
                            <p className={expired ? "text-[#a32020]" : "text-[#b5520a]"}>
                              {expired
                                ? "Link expired · press Resend"
                                : `Waiting to join · ${l.invitesSent ? `emailed${l.invitesSent > 1 ? ` ${l.invitesSent}×` : ""}` : "not emailed"}${l.linkUntil ? ` · link works until ${new Date(l.linkUntil).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}`}
                            </p>
                            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[#1c47a8]">
                              <button type="button" disabled={pending} onClick={() => resend(l)} className="inline-flex items-center gap-1 hover:underline">
                                <MailPlus aria-hidden className="size-3.5" /> Resend email
                              </button>
                              {l.token && !expired && (
                                <>
                                  <button type="button" onClick={() => whatsApp(l)} className="inline-flex items-center gap-1 hover:underline">
                                    {copied === `wa-${l.seatId}` ? <Check aria-hidden className="size-3.5" /> : <MessageCircle aria-hidden className="size-3.5" />}
                                    {copied === `wa-${l.seatId}` ? "Copied" : "Copy WhatsApp message"}
                                  </button>
                                  <button type="button" onClick={() => copy(l.seatId, link(l.token!))} className="inline-flex items-center gap-1 hover:underline">
                                    {copied === l.seatId ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
                                    {copied === l.seatId ? "Copied" : "Copy link"}
                                  </button>
                                </>
                              )}
                            </p>
                          </div>
                        );
                      })()}
                    </td>
                    <td className="px-3 py-3 text-[#41506b]">
                      {l.status === "active" ? ago(l.lastActive) : "—"}
                      {l.shared && (
                        <span title="Signed in from many devices in 30 days. One login is for one learner." className="mt-0.5 block text-[11.5px] font-bold text-[#a32020]">
                          {l.devices} devices · shared?
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{l.questions}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{l.sittings}</td>
                    <td className="px-3 py-3">
                      <div className="flex gap-1.5">
                        {l.criteria.map((c) => (
                          <span
                            key={c.key}
                            title={c.share === null ? `Criterion ${c.key}: no work yet` : `Criterion ${c.key}: ${Math.round(c.share * 100)}% of marks`}
                            className="inline-flex min-w-[2.6rem] items-center justify-center gap-1 rounded-md px-1.5 py-1 font-mono text-[11px] font-bold"
                            style={{ background: CRITERION_TINT[c.key], color: CRITERION_COLOUR[c.key], opacity: c.level === null ? 0.45 : 1 }}
                          >
                            {c.key} {c.level ?? "–"}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button type="button" onClick={() => remove(l)} disabled={pending} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] font-semibold text-[#a32020] hover:bg-[#fdecec]">
                        <X aria-hidden className="size-4" /> Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
