"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { CONTACT } from "@/lib/contact";
import { CalendarCheck, Loader2, Send, X } from "lucide-react";
import { createBooking } from "@/lib/bookings/api";
import { recordDemoRequestLead } from "@/lib/leads/demo-actions";

type BookDemoModalProps = {
  open: boolean;
  onClose: () => void;
  /** Tutor.id — when present the form creates a real DemoBooking. */
  tutorId?: string;
  tutorName?: string;
  defaultSubject?: string;
  defaultBoard?: string;
};

const BOARD_OPTIONS = ["IB (PYP)", "IB (MYP)", "IB (DP)", "IB (CP)", "Cambridge IGCSE", "Edexcel IGCSE", "CBSE", "ICSE", "State Board", "Other"];
const TIME_SLOTS = [
  "Morning (8 AM – 11 AM)",
  "Late Morning (11 AM – 1 PM)",
  "Afternoon (1 PM – 4 PM)",
  "Evening (4 PM – 7 PM)",
  "Late Evening (7 PM – 9 PM)",
];

/** Slot label -> hour the demo starts, so the API gets a real timestamp. */
const SLOT_START_HOUR: Record<string, number> = {
  "Morning (8 AM – 11 AM)": 8,
  "Late Morning (11 AM – 1 PM)": 11,
  "Afternoon (1 PM – 4 PM)": 13,
  "Evening (4 PM – 7 PM)": 16,
  "Late Evening (7 PM – 9 PM)": 19,
};

/** Falls back to tomorrow 10am when the student leaves date/slot blank. */
function toScheduledAt(date: string, slot: string): string {
  const when = date ? new Date(`${date}T00:00:00`) : new Date(Date.now() + 86_400_000);
  when.setHours(SLOT_START_HOUR[slot] ?? 10, 0, 0, 0);
  return when.toISOString();
}

const initialState = {
  name: "",
  phone: "",
  email: "",
  classGrade: "",
  board: "",
  subject: "",
  schoolName: "",
  location: "",
  preferredDate: "",
  preferredTime: "",
  mode: "Online",
  notes: "",
};

/**
 * The form lives in `BookDemoDialog`, which mounts on open and unmounts on
 * close. Its state therefore starts fresh every time: no "sent" screen left
 * over from the last tutor, and the subject and board defaults of the tutor
 * the modal was opened for rather than the first one it ever saw.
 */
export function BookDemoModal(props: BookDemoModalProps) {
  if (!props.open) return null;
  return <BookDemoDialog {...props} />;
}

/** The page the request came from, for the demand desk's source breakdown. */
function sourcePage(): string {
  return window.location.pathname.slice(0, 300);
}

function BookDemoDialog({ onClose, tutorId, tutorName, defaultSubject, defaultBoard }: BookDemoModalProps) {
  const [form, setForm] = useState({
    ...initialState,
    subject: defaultSubject ?? "",
    board: defaultBoard ?? "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = original;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const update = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!form.name.trim() || !form.phone.trim() || !form.classGrade.trim() || !form.subject.trim() || !form.board.trim()) {
      setError("Please fill in name, phone, class, board and subject.");
      return;
    }

    setSubmitting(true);

    const lines = [
      "Hi IB Gram team! I would like to book a *Free Trial Class*.",
      "",
      `Name: ${form.name.trim()}`,
      `Phone: ${form.phone.trim()}`,
    ];
    if (form.email.trim()) lines.push(`Email: ${form.email.trim()}`);
    lines.push(
      `Class / Grade: ${form.classGrade.trim()}`,
      `Board / Curriculum: ${form.board}`,
      `Subject(s): ${form.subject.trim()}`,
    );
    if (form.schoolName.trim()) lines.push(`School: ${form.schoolName.trim()}`);
    if (form.location.trim()) lines.push(`Location / Area: ${form.location.trim()}`);
    lines.push(`Mode: ${form.mode}`);
    if (form.preferredDate) lines.push(`Preferred Date: ${form.preferredDate}`);
    if (form.preferredTime) lines.push(`Preferred Time: ${form.preferredTime}`);
    if (tutorName) lines.push(`Interested Tutor: ${tutorName}`);
    if (form.notes.trim()) {
      lines.push("", `Notes: ${form.notes.trim()}`);
    }
    lines.push("", "(Sent via IB Gram website)");

    // No tutorId (generic enquiry surfaces): keep the WhatsApp hand-off, and
    // put the same enquiry on the demand desk through the contact intake every
    // other public form uses. Sent first and with `keepalive`, so it survives
    // the tab switching away; not awaited, because the WhatsApp window has to
    // open inside the click or Safari blocks it. A refused post loses nothing:
    // the same words are already on their way to the team on WhatsApp.
    if (!tutorId) {
      void fetch("/api/contact/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        // Clipped to the intake's limits (name 160, message 5000): over them it
        // refuses the whole enquiry, and nobody would ever see that 400.
        body: JSON.stringify({
          name: form.name.trim().slice(0, 160),
          phone: form.phone.trim(),
          email: form.email.trim(),
          inquiryType: "Free trial class",
          message: lines.slice(2, -2).join("\n").slice(0, 5000),
          sourcePage: sourcePage(),
        }),
      }).catch(() => undefined);
      const text = encodeURIComponent(lines.join("\n"));
      window.open(`https://wa.me/${CONTACT.whatsappDigits}?text=${text}`, "_blank", "noopener,noreferrer");
      setSubmitting(false);
      onClose();
      return;
    }

    try {
      const result = await createBooking({
        tutorId,
        subject: form.subject.trim(),
        scheduledAt: toScheduledAt(form.preferredDate, form.preferredTime),
        notes: lines.slice(2).join("\n"),
      });
      // Owned on the demand desk before the family sees "sent". The request
      // already exists either way, so a failure here must not read as a failed
      // booking (they would book again): the demo-lead sweep picks it up.
      if (result.requestId) {
        await recordDemoRequestLead({ requestId: result.requestId, sourcePage: sourcePage() }).catch(() => undefined);
      }
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send your request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-demo-title"
      className="fixed inset-0 z-[120] flex items-end md:items-center justify-center bg-black/60 p-0 md:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-full md:max-w-lg max-h-[95vh] overflow-y-auto bg-card border border-border rounded-t-2xl md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 id="book-demo-title" className="text-lg font-bold text-foreground">
            Book a Free Trial
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="size-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/40 flex items-center justify-center transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {sent ? (
          <div className="p-8 text-center">
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-primary/10">
              <CalendarCheck className="size-6 text-primary" />
            </div>
            <h3 className="mb-2 text-lg font-bold text-foreground">Demo request sent</h3>
            <p className="mb-6 text-sm text-muted-foreground">
              {tutorName ? `${tutorName} has been emailed` : "The tutor has been emailed"} and will confirm a time shortly.
              You can track it under <strong>My demos</strong> in your dashboard.
            </p>
            <Button type="button" onClick={onClose} className="h-11 rounded-xl px-6">Done</Button>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="p-5 space-y-3">
          {tutorName && (
            <div className="rounded-xl border border-primary/25 bg-primary/10 px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Selected tutor</p>
              <p className="mt-1 text-sm font-bold text-foreground">{tutorName}</p>
            </div>
          )}

          <Field label="Full Name *">
            <input
              required
              type="text"
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="Student or parent name"
              className={inputCls}
            />
          </Field>

          <Field label="Phone / WhatsApp *">
            <input
              required
              type="tel"
              maxLength={40}
              value={form.phone}
              onChange={(e) => update("phone", e.target.value)}
              placeholder="+91 ..."
              className={inputCls}
            />
          </Field>

          <Field label="Email">
            <input
              type="email"
              value={form.email}
              onChange={(e) => update("email", e.target.value)}
              placeholder="name@example.com"
              className={inputCls}
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Class / Grade *">
              <input
                required
                type="text"
                value={form.classGrade}
                onChange={(e) => update("classGrade", e.target.value)}
                placeholder="e.g. Grade 10"
                className={inputCls}
              />
            </Field>

            <Field label="Board *">
              <select
                required
                value={form.board}
                onChange={(e) => update("board", e.target.value)}
                className={inputCls}
              >
                <option value="">Select…</option>
                {BOARD_OPTIONS.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Subject(s) *">
            <input
              required
              type="text"
              value={form.subject}
              onChange={(e) => update("subject", e.target.value)}
              placeholder="e.g. Math, Physics"
              className={inputCls}
            />
          </Field>

          <Field label="School Name">
            <input
              type="text"
              value={form.schoolName}
              onChange={(e) => update("schoolName", e.target.value)}
              placeholder="School name"
              className={inputCls}
            />
          </Field>

          <Field label="Location / Area">
            <input
              type="text"
              value={form.location}
              onChange={(e) => update("location", e.target.value)}
              placeholder="e.g. Sector 56, Gurugram"
              className={inputCls}
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Date">
              <input
                type="date"
                value={form.preferredDate}
                onChange={(e) => update("preferredDate", e.target.value)}
                className={inputCls}
              />
            </Field>

            <Field label="Time Slot">
              <select
                value={form.preferredTime}
                onChange={(e) => update("preferredTime", e.target.value)}
                className={inputCls}
              >
                <option value="">Select…</option>
                {TIME_SLOTS.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Mode">
            <div className="flex gap-2">
              {(["Online", "Home Tuition", "Either"] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  onClick={() => update("mode", m)}
                  className={`flex-1 h-9 rounded-md text-sm font-semibold border transition-colors ${
                    form.mode === m
                      ? "bg-primary/10 text-primary border-primary"
                      : "bg-card text-muted-foreground border-border hover:text-foreground"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Notes">
            <textarea
              value={form.notes}
              onChange={(e) => update("notes", e.target.value)}
              placeholder="Any extra context (optional)"
              rows={2}
              className={`${inputCls} resize-none py-2`}
            />
          </Field>

          {error && (
            <p className="text-sm text-red-700" role="alert">{error}</p>
          )}

          <div className="flex gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="h-11 px-4 rounded-md font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              className="flex-1 h-11 rounded-md bg-[#25D366] hover:bg-[#1ebe5b] text-white font-semibold flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" /> {tutorId ? "Sending…" : "Opening…"}
                </>
              ) : (
                <>
                  <Send className="size-4" /> {tutorId ? "Send request" : "Send on WhatsApp"}
                </>
              )}
            </Button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}

const inputCls =
  "h-10 w-full bg-background border border-border rounded-md px-3 text-sm text-foreground focus:border-primary focus:outline-none transition-colors";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
