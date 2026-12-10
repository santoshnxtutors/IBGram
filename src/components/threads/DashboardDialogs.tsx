"use client";

import { useEffect, useState } from "react";
import {
  CalendarClock,
  ExternalLink,
  Flag,
  GraduationCap,
  Headset,
  Loader2,
  Mail,
  Phone,
  Plus,
  Video,
  X,
} from "lucide-react";

import { tutorButton } from "@/components/tutor";
import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import {
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  parseReport,
  type ReportReason,
} from "@/lib/student/support";

import { reportMessageAction } from "./report-action";

/** The counterparty's details, from `/api/chat/conversations/{id}/profile/`. */
type ContactProfile = {
  role: "student" | "tutor";
  id: string;
  name: string;
  /** Null when the viewer is the tutor: a student's address is not theirs to have. */
  email: string | null;
  avatarUrl: string | null;
  headline: string | null;
  bio: string | null;
  goals: string | null;
  phone: string | null;
  subjects: string[];
  facts: Array<{ label: string; value: string }>;
  publicUrl: string | null;
  permanent: boolean;
  classes: { total: number; completed: number };
  upcoming: { id: string; subject: string; scheduledAt: string; status: string; meetLink: string | null } | null;
};

type Contact = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  subject: string | null;
  conversationId: string | null;
};

/** No margin and no height: each use adds its own, so two never fight in one class list. */
const FIELD =
  "w-full min-w-0 rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3 text-sm text-[var(--ac-ink)] outline-none focus:border-[var(--ac-navy-500)]";
const ERROR =
  "rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] bg-[var(--ac-danger-50)] px-3 py-2 text-xs font-semibold text-[var(--ac-danger)]";
const BUSY = "disabled:cursor-not-allowed disabled:opacity-55";
const CLOSE =
  "shrink-0 rounded-[var(--ac-radius-sm)] p-1 text-[var(--ac-ink-3)] hover:bg-[var(--ac-surface-2)]";
const OVERLAY = { boxShadow: "var(--ac-shadow-overlay)" } as const;

export function Dialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[var(--ac-scrim)] p-4" onClick={onClose} role="dialog" aria-label={title}>
      <div
        className="max-h-full w-full max-w-md overflow-y-auto rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5"
        style={OVERLAY}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="min-w-0 text-lg font-semibold text-[var(--ac-ink)]">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className={CLOSE}>
            <X className="size-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Who you are talking to: a slide-over with their details and the classes the
 * two of you share. Opens from the thread header.
 */
export function ContactPanel({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const [profile, setProfile] = useState<ContactProfile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/chat/conversations/${conversationId}/profile/`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => setProfile(b?.profile ?? null))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [conversationId]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[var(--ac-scrim)]" onClick={onClose} role="dialog" aria-label="Profile">
      <aside
        className="flex h-full w-full max-w-sm flex-col overflow-y-auto border-l border-[var(--ac-line)] bg-[var(--ac-surface)]"
        style={OVERLAY}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--ac-line)] px-4 py-3">
          <h3 className="ac-section">{profile?.role === "tutor" ? "Tutor profile" : "Student profile"}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className={CLOSE}>
            <X className="size-5" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center text-[var(--ac-ink-3)]">
            <Loader2 className="size-5 animate-spin" />
          </div>
        ) : !profile ? (
          <p className="p-6 text-center text-sm text-[var(--ac-ink-3)]">Could not load this profile.</p>
        ) : (
          <div className="space-y-5 p-5">
            <div className="flex flex-col items-center text-center">
              <PersonAvatar src={profile.avatarUrl} name={profile.name} className="size-24 text-2xl" />
              <h4 className="mt-3 text-xl font-semibold text-[var(--ac-ink)]">{profile.name}</h4>
              {profile.headline && <p className="mt-0.5 text-sm text-[var(--ac-ink-2)]">{profile.headline}</p>}
              {profile.permanent && (
                <span className="mt-2 rounded-full bg-[var(--ac-ok-50)] px-2.5 py-1 text-[length:var(--ac-text-micro)] font-semibold uppercase tracking-wide text-[var(--ac-ok)]">
                  Booked — permanent chat
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-3 text-center">
                <p className="ac-num text-2xl font-semibold text-[var(--ac-ink)]">{profile.classes.total}</p>
                <p className="ac-section mt-0.5">Classes booked</p>
              </div>
              <div className="rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-3 text-center">
                <p className="ac-num text-2xl font-semibold text-[var(--ac-ink)]">{profile.classes.completed}</p>
                <p className="ac-section mt-0.5">Completed</p>
              </div>
            </div>

            {profile.upcoming && (
              <div className="rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-navy-50)] p-3">
                <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--ac-navy-500)]">
                  <CalendarClock className="size-3.5" /> Next class
                </p>
                <p className="mt-1 font-semibold text-[var(--ac-ink)]">{profile.upcoming.subject}</p>
                <p className="text-sm text-[var(--ac-ink-2)]">
                  {new Date(profile.upcoming.scheduledAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                </p>
                {profile.upcoming.meetLink && (
                  <a href={profile.upcoming.meetLink} target="_blank" rel="noreferrer" {...tutorButton("primary", "mt-2")}>
                    <Video className="size-3.5" /> Join
                  </a>
                )}
              </div>
            )}

            {profile.subjects.length > 0 && (
              <div>
                <p className="ac-section mb-2 flex items-center gap-1.5">
                  <GraduationCap className="size-3.5" /> Subjects
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {profile.subjects.map((s) => (
                    <span
                      key={s}
                      className="rounded-[var(--ac-radius-sm)] bg-[var(--ac-surface-2)] px-2 py-1 text-xs font-semibold text-[var(--ac-ink)]"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {profile.facts.length > 0 && (
              <dl className="space-y-2 rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-3">
                {profile.facts.map((f) => (
                  <div key={f.label} className="flex gap-3 text-sm">
                    <dt className="w-24 shrink-0 font-semibold text-[var(--ac-ink-3)]">{f.label}</dt>
                    <dd className="min-w-0 font-medium text-[var(--ac-ink)]">{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}

            {(profile.bio || profile.goals) && (
              <div>
                <p className="ac-section mb-1">{profile.goals ? "Goals" : "About"}</p>
                <p className="whitespace-pre-line text-sm leading-relaxed text-[var(--ac-ink-2)]">{profile.goals ?? profile.bio}</p>
              </div>
            )}

            <div className="space-y-1.5">
              {profile.email && (
                <ContactLink href={`mailto:${profile.email}`} icon={<Mail className="size-4" />}>
                  <span className="min-w-0 truncate">{profile.email}</span>
                </ContactLink>
              )}
              {profile.phone && (
                <ContactLink href={`tel:${profile.phone}`} icon={<Phone className="size-4" />}>
                  {profile.phone}
                </ContactLink>
              )}
              {profile.publicUrl && (
                <ContactLink href={profile.publicUrl} external icon={<ExternalLink className="size-4" />}>
                  View full profile
                </ContactLink>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

function ContactLink({
  href,
  icon,
  external = false,
  children,
}: {
  href: string;
  icon: React.ReactNode;
  external?: boolean;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      className="flex min-w-0 items-center gap-2.5 rounded-[var(--ac-radius)] border border-[var(--ac-line)] px-3 py-2.5 text-sm font-semibold text-[var(--ac-ink)] hover:bg-[var(--ac-surface-2)]"
    >
      <span className="shrink-0 text-[var(--ac-ink-3)]">{icon}</span>
      {children}
    </a>
  );
}

/**
 * Tutor-only: schedule a class in the IB Gram Studio and post it to the chat.
 *
 * This was `MeetButton` and it minted a Google Meet link. The Studio is built,
 * so a class is now a real `TeachingSession` with a room of its own — which
 * also puts it on both timetables and lets it feed attendance and earnings,
 * none of which a Meet URL in a chat bubble could do.
 *
 * teacherplan.md §7 Phase T6, "Done when": *"a tutor teaches a paid class in
 * it and does not ask for the Meet link."*
 */
export function StartClassButton({
  onCreate,
}: {
  onCreate: (startsAt: string | null, minutes: number, note: string, subject: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [note, setNote] = useState("");
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async (startsAt: string | null) => {
    setBusy(true);
    await onCreate(startsAt, minutes, note, subject);
    setBusy(false);
    setOpen(false);
    setNote("");
  };

  // A class without a subject is a row the timetable, the lesson note and the
  // ledger all have to render as "(none)". Required here rather than defaulted
  // to something wrong.
  const ready = subject.trim().length > 0;

  return (
    <>
      <button type="button" {...tutorButton("primary", "shrink-0")} onClick={() => setOpen(true)}>
        <Video className="size-4" /> <span className="hidden sm:inline">Start a class</span>
      </button>
      {open && (
        <Dialog title="Start a class" onClose={() => setOpen(false)}>
          <p className="text-sm text-[var(--ac-ink-2)]">
            Puts the class on both your timetables and opens it in the IB Gram classroom — the whiteboard, graphing
            and past papers are in there. No link to install or share.
          </p>
          <label htmlFor="class-subject" className="ac-section mt-4 block">Subject</label>
          <input
            id="class-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Physics HL"
            className={`${FIELD} mt-1 h-11`}
          />
          <label htmlFor="class-when" className="ac-section mt-3 block">Starts at</label>
          <input
            id="class-when"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            className={`${FIELD} mt-1 h-11`}
          />
          <label htmlFor="class-length" className="ac-section mt-3 block">Length</label>
          <select
            id="class-length"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
            className={`${FIELD} mt-1 h-11`}
          >
            {[30, 45, 60, 90, 120].map((n) => (
              <option key={n} value={n}>{n} minutes</option>
            ))}
          </select>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Message to send with the link (optional)"
            aria-label="Message to send with the class"
            className={`${FIELD} mt-3 h-11`}
          />
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => create(null)}
              disabled={busy || !ready}
              {...tutorButton("primary", `min-h-11 flex-1 ${BUSY}`)}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Video className="size-4" />} Start now
            </button>
            <button
              type="button"
              onClick={() => create(when || null)}
              disabled={busy || !ready || !when}
              {...tutorButton("ghost", `min-h-11 flex-1 ${BUSY}`)}
            >
              Schedule
            </button>
          </div>
          {!ready && <p className="mt-2 text-xs text-[var(--ac-ink-3)]">Add the subject and both buttons turn on.</p>}
        </Dialog>
      )}
    </>
  );
}

/** Tutor-only: pick a student from their bookings, or add one by email. */
export function NewChatDialog({
  onClose,
  onStart,
  onOpen,
}: {
  onClose: () => void;
  onStart: (payload: { studentId?: string; email?: string }) => Promise<string | null>;
  onOpen: (conversationId: string) => void;
}) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/chat/contacts/", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { contacts: [] }))
      .then((b) => setContacts(b.contacts ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const start = async (payload: { studentId?: string; email?: string }) => {
    setBusy(true);
    setError(await onStart(payload));
    setBusy(false);
  };

  return (
    <Dialog title="New chat" onClose={onClose}>
      {error && <p role="alert" className={`${ERROR} mb-3`}>{error}</p>}

      <p className="ac-section">Your students</p>
      <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {loading ? (
          <p className="flex items-center gap-2 py-3 text-sm text-[var(--ac-ink-3)]">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : contacts.length === 0 ? (
          <p className="py-2 text-sm text-[var(--ac-ink-3)]">No students have booked you yet — add one by email below.</p>
        ) : (
          contacts.map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={busy}
              onClick={() => (c.conversationId ? (onOpen(c.conversationId), onClose()) : start({ studentId: c.id }))}
              className={`flex w-full items-center gap-3 rounded-[var(--ac-radius-sm)] p-2 text-left hover:bg-[var(--ac-surface-2)] ${BUSY}`}
            >
              <PersonAvatar src={c.avatarUrl} name={c.name} className="size-9 text-xs" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-[var(--ac-ink)]">{c.name}</span>
                <span className="block truncate text-xs text-[var(--ac-ink-3)]">{c.subject ?? c.email}</span>
              </span>
              <span className="shrink-0 text-xs font-semibold text-[var(--ac-navy-500)]">{c.conversationId ? "Open" : "Start"}</span>
            </button>
          ))
        )}
      </div>

      <label htmlFor="new-chat-email" className="ac-section mt-4 block">Or add by email</label>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) start({ email: email.trim() });
        }}
      >
        <input
          id="new-chat-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="student@email.com"
          className={`${FIELD} h-11 flex-1`}
        />
        <button type="submit" disabled={busy || !email.trim()} {...tutorButton("primary", `min-h-11 shrink-0 px-4 ${BUSY}`)}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : "Add"}
        </button>
      </form>
      <p className="mt-2 text-xs text-[var(--ac-ink-3)]">The student needs an IB Gram account with that email.</p>
    </Dialog>
  );
}

/**
 * "Message operations" — opens a `kind: "support"` thread with the viewer in
 * it, for both the student and the tutor dashboard.
 *
 * It asks for one line and nothing else. Routing rules and the SLA clock are a
 * separate chunk; all this does is make the thread exist with the right kind
 * and the right participant, which is what the inbox needs to find it.
 */
export function SupportButton({
  compact = false,
  onOpened,
}: {
  /** Icon-only, for the list's search row. */
  compact?: boolean;
  onOpened?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    const text = subject.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/threads/support/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: text }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not reach operations.");
      setDone(true);
      setSubject("");
      onOpened?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not reach operations.");
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setOpen(false);
    setDone(false);
    setError(null);
  };

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Message operations"
          aria-label="Message operations"
          className="grid size-10 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink-3)] hover:bg-[var(--ac-surface-2)]"
        >
          <Headset className="size-5" />
        </button>
      ) : (
        <button type="button" {...tutorButton("ghost")} onClick={() => setOpen(true)}>
          <Headset className="size-4" /> Message operations
        </button>
      )}

      {open && (
        <Dialog title="Message operations" onClose={close}>
          {done ? (
            <>
              <p role="status" className="text-sm text-[var(--ac-ink-2)]">
                Operations has your request and will reply in this conversation. You will be notified when they do.
              </p>
              <button type="button" {...tutorButton("primary", "mt-5 min-h-11 w-full")} onClick={close}>
                Done
              </button>
            </>
          ) : (
            <>
              <p className="text-sm text-[var(--ac-ink-2)]">
                For anything the IB Gram team should handle — billing, scheduling, a problem with a class.
              </p>
              {error && <p role="alert" className={`${ERROR} mt-3`}>{error}</p>}
              <label htmlFor="support-subject" className="ac-section mt-4 block">
                What do you need help with?
              </label>
              <textarea
                id="support-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                rows={3}
                maxLength={300}
                placeholder="My invoice for October is wrong"
                className={`${FIELD} mt-1 resize-none py-2`}
              />
              <button
                type="button"
                onClick={submit}
                disabled={busy || !subject.trim()}
                {...tutorButton("primary", `mt-4 min-h-11 w-full ${BUSY}`)}
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Open a support thread
              </button>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

/**
 * "Report this message" — and, in the same step, "block them".
 *
 * Block is a box on the report rather than a button of its own, so a block can
 * never happen without operations being told (see `fileReport`). That is the
 * case they most need to hear about: a family blocking the person teaching
 * their child. Nothing here refuses to block a current tutor, on purpose.
 *
 * The reasons and the "other needs words" rule come from `parseReport`, the
 * function the server runs, so the button turns on exactly when the server
 * would accept what is in the form.
 */
export function ReportDialog({
  messageId,
  senderName,
  canBlock,
  onClose,
}: {
  messageId: string;
  /** A first name, or "The sender" when the line is not from the other person. */
  senderName: string;
  /** False for a line that is not from the other person — an operations reply is reported, never blocked. */
  canBlock: boolean;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [block, setBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const draft = parseReport({ reason, note });
  const blocking = canBlock && block;

  const submit = async () => {
    if (!draft.ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await reportMessageAction({ messageId, reason, note, block: blocking });
      if (result.ok) setDone(result.message);
      else setError(result.error);
    } catch {
      // A thrown action reaches the browser as an opaque digest; the person
      // still needs to know the report did not go.
      setError("The report could not be sent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={done ? "Report sent" : "Report this message"} onClose={onClose}>
      {done ? (
        <>
          <p role="status" className="text-sm text-[var(--ac-ink-2)]">{done}</p>
          <button type="button" {...tutorButton("primary", "mt-5 min-h-11 w-full")} onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <>
          <p className="text-sm text-[var(--ac-ink-2)]">
            The IBGram safety team reads every report. {senderName} is not told about it.
          </p>
          {error && <p role="alert" className={`${ERROR} mt-3`}>{error}</p>}

          <fieldset className="mt-4 min-w-0">
            <legend className="ac-section">What is wrong?</legend>
            <div className="mt-2 flex flex-col gap-1.5">
              {REPORT_REASONS.map((value) => (
                <label
                  key={value}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--ac-radius-sm)] border border-[var(--ac-line)] px-3 text-sm text-[var(--ac-ink)] has-[:checked]:border-[var(--ac-navy-500)] has-[:checked]:bg-[var(--ac-navy-50)]"
                >
                  <input
                    type="radio"
                    name="report-reason"
                    value={value}
                    checked={reason === value}
                    onChange={() => setReason(value)}
                    className="size-4 shrink-0 accent-[var(--ac-navy-500)]"
                  />
                  <span className="min-w-0">{REPORT_REASON_LABELS[value]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <label htmlFor="report-note" className="ac-section mt-4 block">
            {reason === "other" ? "What happened?" : "Anything to add? (optional)"}
          </label>
          <textarea
            id="report-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={REPORT_NOTE_MAX}
            className={`${FIELD} mt-1 resize-none py-2`}
          />

          {canBlock && (
            <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm text-[var(--ac-ink)]">
              <input
                type="checkbox"
                checked={block}
                onChange={(e) => setBlock(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-[var(--ac-navy-500)]"
              />
              <span className="min-w-0">
                <span className="block font-semibold">Also block {senderName}</span>
                <span className="block text-[var(--ac-ink-2)]">
                  They will not be able to message you here, and they are not told.
                </span>
              </span>
            </label>
          )}

          <button
            type="button"
            onClick={submit}
            disabled={!draft.ok || busy}
            {...tutorButton("primary", `mt-5 min-h-11 w-full ${BUSY}`)}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Flag className="size-4" />}{" "}
            {blocking ? "Report and block" : "Send report"}
          </button>
          {!draft.ok && <p className="mt-2 text-xs text-[var(--ac-ink-3)]">{draft.error}</p>}
        </>
      )}
    </Dialog>
  );
}
