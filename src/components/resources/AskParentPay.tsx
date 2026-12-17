"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Globe2, Loader2, Mail, MessageCircle, Send, Share2, ShieldCheck, X } from "lucide-react";

import { cancelPayLinkAction, createPayLinkAction, emailPayLinkAction } from "@/lib/resources/pay-link-actions";
import type { PayLinkView } from "@/lib/resources/pay-links";

/**
 * "Ask a parent to pay", in the student's locked resource. The student makes
 * a private link (optionally with the parent's email, a greeting and a note),
 * then sends it: we email it for them, or they send it on WhatsApp, copy it,
 * or use the phone's own share sheet for any other app. The parent pays with
 * no account and it opens here.
 */

const field =
  "h-11 w-full rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3.5 text-[15px] text-[var(--ac-ink)] placeholder:text-[var(--ac-ink-3)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ac-navy-500)]";
const action =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-4 text-[14px] font-semibold text-[var(--ac-ink)] transition-colors hover:border-[var(--ac-navy-500)] hover:bg-[var(--ac-surface-2)] disabled:cursor-not-allowed disabled:opacity-55";

const STATUS: Record<PayLinkView["status"], { label: string; tone: string }> = {
  open: { label: "Waiting for payment", tone: "bg-[var(--ac-surface-2)] text-[var(--ac-navy-500)]" },
  paid: { label: "Paid", tone: "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]" },
  expired: { label: "Expired", tone: "bg-[#fbf0e6] text-[#7a3a06]" },
  cancelled: { label: "Cancelled", tone: "bg-[var(--ac-surface-2)] text-[var(--ac-ink-3)]" },
};

export function AskParentPay({ slug, course, initial }: { slug: string; course: string; initial: PayLinkView[] }) {
  const [links, setLinks] = useState(initial);
  const open = links.find((l) => l.status === "open") ?? null;
  const last = links[0] ?? null;
  const [editing, setEditing] = useState(!open);
  const [email, setEmail] = useState(open?.parentEmail ?? "");
  const [name, setName] = useState(open?.parentName ?? "");
  const [note, setNote] = useState(open?.message ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);

  useEffect(() => {
    // After mount only: the server render has no navigator.
    Promise.resolve(typeof navigator !== "undefined" && typeof navigator.share === "function").then(setCanShare);
  }, []);

  const put = (link: PayLinkView) => setLinks((all) => [link, ...all.filter((l) => l.id !== link.id)]);

  async function make(andEmail: boolean) {
    setBusy("make");
    setError(null);
    setNotice(null);
    const made = await createPayLinkAction(slug, { parentEmail: email, parentName: name, message: note }).catch(() => null);
    if (!made?.ok) {
      setBusy(null);
      return setError(made?.error ?? "We could not reach our server. Try again.");
    }
    put(made.link);
    setEditing(false);
    if (andEmail && made.link.canEmail) {
      const sent = await emailPayLinkAction(made.link.id).catch(() => null);
      if (sent?.ok) {
        put(sent.link);
        setNotice(`Emailed to ${made.link.parentEmail}. Ask them to check spam if it is not there in a few minutes.`);
      } else setError(sent?.error ?? "The email did not go. Send it on WhatsApp instead.");
    } else setNotice("Your pay link is ready. Send it on WhatsApp, by email or any app.");
    setBusy(null);
  }

  async function resend(link: PayLinkView) {
    setBusy("email");
    setError(null);
    const sent = await emailPayLinkAction(link.id).catch(() => null);
    if (sent?.ok) {
      put(sent.link);
      setNotice(`Emailed to ${link.parentEmail}.`);
    } else setError(sent?.error ?? "The email did not go. Send it on WhatsApp instead.");
    setBusy(null);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${what} copied. Paste it into any app.`);
    } catch {
      setError("Your browser blocked copying. Select the link and copy it yourself.");
    }
  }

  async function share(link: PayLinkView) {
    try {
      await navigator.share({ title: `Pay for ${course}`, text: link.share.replace(link.url, "").trim(), url: link.url });
    } catch {
      /* closed the share sheet */
    }
  }

  async function cancel(link: PayLinkView) {
    setBusy("cancel");
    setError(null);
    const done = await cancelPayLinkAction(link.id).catch(() => null);
    if (done?.ok) {
      put({ ...link, status: "cancelled", canEmail: false });
      setEditing(true);
      setNotice("Link cancelled. It no longer works.");
    } else setError(done?.error ?? "We could not cancel it. Try again.");
    setBusy(null);
  }

  return (
    <section
      id="ask-parent"
      aria-labelledby="ask-parent-title"
      className="scroll-mt-6 rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5 shadow-[0_18px_40px_-28px_rgba(15,35,80,0.35)] sm:p-7"
    >
      <div className="grid gap-6 @3xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] @3xl:gap-10">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--ac-ink-3)]">Someone else paying?</p>
          <h2 id="ask-parent-title" className="mt-1 text-[1.45rem] font-extrabold tracking-[-0.02em] text-[var(--ac-ink)]">
            Ask a parent to pay
          </h2>
          <p className="mt-2 text-[15px] leading-relaxed text-[var(--ac-ink-2)]">
            Send a private pay link by email, WhatsApp or any app. They see the course and the price, pay without making an account, and it opens
            here on your account the moment they do.
          </p>
          <ul className="mt-4 space-y-2.5 text-[14px] text-[var(--ac-ink-2)]">
            <li className="flex gap-2.5">
              <Globe2 aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--ac-navy-500)]" />
              Cards from any country (Visa, Mastercard, Amex) in their own currency; in India also UPI, netbanking and wallets
            </li>
            <li className="flex gap-2.5">
              <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--ac-navy-500)]" />
              Secure payment by Razorpay; the receipt goes to whoever pays
            </li>
            <li className="flex gap-2.5">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--ac-navy-500)]" />
              The link works for 7 days and pays once. Nothing inside the course is shown on it
            </li>
          </ul>
        </div>

        <div className="min-w-0">
          {editing || !open ? (
            <form
              className="grid gap-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                void make(Boolean(email.trim()));
              }}
            >
              {last && last.status !== "open" && (
                <p className={`justify-self-start rounded-full px-3 py-1 text-[12px] font-bold ${STATUS[last.status].tone}`}>
                  Your last link: {STATUS[last.status].label.toLowerCase()}
                </p>
              )}
              <label className="grid gap-1.5">
                <span className="text-[13px] font-bold text-[var(--ac-ink)]">
                  Parent&rsquo;s email <span className="font-medium text-[var(--ac-ink-3)]">(optional: we send it for you)</span>
                </span>
                <input type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="parent@example.com" maxLength={254} className={field} />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[13px] font-bold text-[var(--ac-ink)]">
                  Greet them as <span className="font-medium text-[var(--ac-ink-3)]">(optional)</span>
                </span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Mum, Dad, Mr Shah…" maxLength={60} className={field} />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[13px] font-bold text-[var(--ac-ink)]">
                  A note from you <span className="font-medium text-[var(--ac-ink-3)]">(optional)</span>
                </span>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  maxLength={280}
                  placeholder="This is the one my teacher recommended for my exams."
                  className={`${field} h-auto py-2.5`}
                />
              </label>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="submit"
                  disabled={busy !== null}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border border-[var(--ac-navy-500)] bg-[var(--ac-navy-500)] px-5 text-[15px] font-bold text-[var(--ac-ink-on-fill)] transition-colors hover:bg-[var(--ac-navy-700)] disabled:opacity-60"
                >
                  {busy === "make" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : email.trim() ? <Mail aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}
                  {email.trim() ? "Make link and email it" : "Make my pay link"}
                </button>
                {open && (
                  <button type="button" onClick={() => setEditing(false)} className={action}>
                    Keep the current link
                  </button>
                )}
              </div>
            </form>
          ) : (
            <div className="grid gap-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-3 py-1 text-[12px] font-bold ${STATUS[open.status].tone}`}>{STATUS[open.status].label}</span>
                <span className="text-[13px] text-[var(--ac-ink-3)]">Works until {open.until}</span>
              </div>
              <label className="grid gap-1.5">
                <span className="text-[13px] font-bold text-[var(--ac-ink)]">Your pay link</span>
                <input readOnly value={open.url} onFocus={(e) => e.currentTarget.select()} className={`${field} font-mono text-[13px]`} />
              </label>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(open.share)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border border-[#1f9d55] bg-[#1f9d55] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#188247]"
                >
                  <MessageCircle aria-hidden className="size-4" />
                  Send on WhatsApp
                </a>
                {open.parentEmail ? (
                  <button type="button" onClick={() => resend(open)} disabled={busy !== null || !open.canEmail} className={action}>
                    {busy === "email" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Mail aria-hidden className="size-4" />}
                    {open.emailsSent > 0 ? `Email again (${open.emailsSent} sent)` : `Email ${open.parentEmail}`}
                  </button>
                ) : (
                  <button type="button" onClick={() => setEditing(true)} className={action}>
                    <Mail aria-hidden className="size-4" />
                    Add an email
                  </button>
                )}
                <button type="button" onClick={() => copy(open.share, "Message and link")} className={action}>
                  <Copy aria-hidden className="size-4" />
                  Copy message
                </button>
                {canShare ? (
                  <button type="button" onClick={() => share(open)} className={action}>
                    <Share2 aria-hidden className="size-4" />
                    More apps
                  </button>
                ) : (
                  <button type="button" onClick={() => copy(open.url, "Link")} className={action}>
                    <Copy aria-hidden className="size-4" />
                    Copy link only
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] font-semibold">
                <button type="button" onClick={() => setEditing(true)} className="text-[var(--ac-navy-500)] underline underline-offset-4">
                  Change email or note
                </button>
                <button type="button" onClick={() => cancel(open)} disabled={busy !== null} className="inline-flex items-center gap-1 text-[var(--ac-ink-3)] underline underline-offset-4 hover:text-[#a32020]">
                  <X aria-hidden className="size-3.5" />
                  Cancel this link
                </button>
              </div>
            </div>
          )}
          <div aria-live="polite">
            {notice && <p className="mt-3 rounded-lg bg-[var(--ac-ok-50)] px-3 py-2 text-[13px] font-semibold text-[var(--ac-ok)]">{notice}</p>}
            {error && (
              <p role="alert" className="mt-3 rounded-lg border border-[#a32020]/30 bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
