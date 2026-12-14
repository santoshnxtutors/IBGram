"use client";

import { CheckCircle2, ChevronDown, Send } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

const INQUIRY_TYPES = [
  "IB or IGCSE tutoring",
  "Diploma Programme (DP) help",
  "Mocks and exam revision",
  "Tutor application",
  "Partnership inquiries",
  "Technical or account issue",
  "General question",
];

export function ContactFormClient() {
  const [formState, setFormState] = useState<"idle" | "submitting" | "success">("idle");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setFormState("submitting");

    const form = e.currentTarget;
    const data = new FormData(form);
    const payload = {
      name: String(data.get("name") ?? ""),
      email: String(data.get("email") ?? ""),
      phone: String(data.get("phone") ?? ""),
      inquiryType: String(data.get("inquiryType") ?? ""),
      message: String(data.get("message") ?? ""),
      company: String(data.get("company") ?? ""), // honeypot
      sourcePage: typeof window !== "undefined" ? window.location.pathname : "/contact-us/",
    };

    try {
      const res = await fetch("/api/contact/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error ?? "Something went wrong. Please try again.");
      }
      form.reset();
      setFormState("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setFormState("idle");
    }
  };

  const label = "mb-1.5 block text-[13px] font-semibold text-foreground/85";

  return (
    <div className="relative">
      {formState === "success" ? (
        <div className="flex min-h-[420px] flex-col items-center justify-center text-center" role="status">
          <div className="mb-6 grid size-16 place-items-center rounded-full bg-accent text-primary ring-8 ring-accent/50">
            <CheckCircle2 className="size-8" />
          </div>
          <h2 className="mb-3 text-2xl font-bold tracking-[-0.02em]">Message received</h2>
          <p className="mb-8 max-w-sm text-muted-foreground">
            An IB Gram academic advisor will reach out within one working day with the next step.
          </p>
          <Button onClick={() => setFormState("idle")} variant="outline" className="h-11 rounded-xl px-5 font-bold">
            Send another message
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Honeypot field — hidden from real users, catches bots. */}
          <div className="absolute -left-[9999px] top-auto h-0 w-0 overflow-hidden" aria-hidden="true">
            <label>
              Company
              <input type="text" name="company" tabIndex={-1} autoComplete="off" />
            </label>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="contact-name" className={label}>Full name</label>
              <input id="contact-name" required name="name" type="text" autoComplete="name" placeholder="Your name" className="mk-field" />
            </div>
            <div>
              <label htmlFor="contact-email" className={label}>Email address</label>
              <input id="contact-email" required name="email" type="email" autoComplete="email" placeholder="you@example.com" className="mk-field" />
            </div>
            <div>
              <label htmlFor="contact-phone" className={label}>Mobile number</label>
              <input id="contact-phone" required name="phone" type="tel" autoComplete="tel" placeholder="With country code" className="mk-field" />
            </div>
            <div>
              <label htmlFor="contact-type" className={label}>What is it about?</label>
              <div className="relative">
                <select
                  id="contact-type"
                  name="inquiryType"
                  defaultValue={INQUIRY_TYPES[0]}
                  className="mk-field cursor-pointer appearance-none pr-10"
                >
                  {INQUIRY_TYPES.map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="contact-message" className={label}>Your message</label>
            <textarea
              id="contact-message"
              required
              name="message"
              placeholder="Board, programme stage, subjects, current concerns and timing preferences."
              className="mk-field min-h-[150px] resize-y py-3.5 leading-relaxed"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-xl border border-rose-400/30 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-relaxed text-muted-foreground sm:max-w-[16rem]">
              We only use these details to reply to you.
            </p>
            <Button
              disabled={formState === "submitting"}
              type="submit"
              className="group h-12 rounded-xl bg-primary px-7 text-base font-bold text-primary-foreground shadow-[0_10px_24px_-10px_rgba(28,71,168,0.6)] transition-all hover:-translate-y-px hover:bg-primary/95 disabled:translate-y-0 disabled:opacity-70"
            >
              {formState === "submitting" ? "Sending…" : "Send message"}
              <Send className="size-4 transition-transform group-hover:translate-x-0.5" />
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
