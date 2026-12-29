"use client";

import { useState } from "react";
import { FileUp, Loader2, MailCheck, Send } from "lucide-react";

import { resendOrgCodeAction, verifyOrgCodeAction } from "@/app/licences/actions";
import { orgInputErrors, PROOF_MAX_BYTES } from "@/lib/resources/org-rules";
import type { OrgView } from "@/lib/resources/orgs";

import { Panel, button } from "./suite/parts";

/**
 * Step 1: the organisation, the official email and a document. Step 2: the
 * 6-digit code sent to that email. Then staff review it.
 */

const field = "mt-1.5 h-11 w-full rounded-xl border border-[#cbd5e3] bg-white px-3.5 text-[14px] outline-none focus:border-[#1c47a8]";
const label = "block text-[13px] font-bold text-[#0b1530]";

export function OrgApplyForm({ initial, verifying, rejected }: { initial: OrgView | null; verifying: boolean; rejected: string | null }) {
  const [step, setStep] = useState<"form" | "code">(verifying ? "code" : "form");
  const [form, setForm] = useState({
    kind: initial?.kind ?? "school",
    name: initial?.name ?? "",
    country: initial?.country ?? "",
    city: initial?.city ?? "",
    website: initial?.website ?? "",
    officialEmail: initial?.officialEmail ?? "",
    role: initial?.role ?? "",
    students: initial?.students ? String(initial.students) : "",
  });
  const [file, setFile] = useState<File | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const errors = orgInputErrors({ ...form, students: form.students ? Number(form.students) : null });
    if (errors.length) return setError(errors[0]);
    if (!file && !initial?.proofName) return setError("Attach a document that proves the organisation.");
    if (file && file.size > PROOF_MAX_BYTES) return setError("The document is over 5 MB. Send a smaller scan or PDF.");
    setBusy(true);
    const body = new FormData();
    for (const [k, v] of Object.entries(form)) body.append(k, v);
    if (file) body.append("proof", file);
    const result = await fetch("/api/resources/org/", { method: "POST", body, credentials: "same-origin" })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string; verify?: boolean }>)
      .catch(() => null);
    setBusy(false);
    if (!result) return setError("We could not reach our server. Try again.");
    if (!result.ok) return setError(result.error ?? "We could not save the application.");
    if (result.verify) {
      setStep("code");
      setNote(`We sent a 6-digit code to ${form.officialEmail}.`);
    } else window.location.reload();
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await verifyOrgCodeAction(code).catch(() => null);
    setBusy(false);
    if (result?.ok) return window.location.reload();
    setError(result?.error ?? "We could not reach our server. Try again.");
  }

  async function resend() {
    setBusy(true);
    setError(null);
    const result = await resendOrgCodeAction().catch(() => null);
    setBusy(false);
    if (result?.ok) setNote(`A new code is on its way to ${form.officialEmail}.`);
    else setError(result?.error ?? "We could not reach our server. Try again.");
  }

  if (step === "code") {
    return (
      <Panel className="p-6">
        <MailCheck aria-hidden className="size-7 text-[#1c47a8]" />
        <h2 className="mt-3 text-lg font-extrabold">Enter the code from your official email</h2>
        <p className="mt-1 text-[#41506b]">{note ?? `We sent a 6-digit code to ${form.officialEmail}.`} It works for 15 minutes; check the spam folder too.</p>
        <form onSubmit={verify} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className={label}>Code</span>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              className={`${field} w-40 text-center font-mono text-[20px] tracking-[0.3em]`}
            />
          </label>
          <button type="submit" disabled={busy || code.length !== 6} className={button.glass}>
            {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null} Confirm
          </button>
          <button type="button" onClick={resend} disabled={busy} className={button.quiet}>
            Send a new code
          </button>
          <button type="button" onClick={() => setStep("form")} className="text-sm font-semibold text-[#1c47a8] hover:underline">
            Change the email
          </button>
        </form>
        {error && <p role="alert" className="mt-3 rounded-lg bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">{error}</p>}
      </Panel>
    );
  }

  return (
    <Panel className="p-6">
      {rejected && (
        <div role="alert" className="mb-5 rounded-xl bg-[#fdecec] px-4 py-3 text-[14px] text-[#a32020]">
          <p className="font-bold">Not approved yet</p>
          <p className="mt-0.5">{rejected}</p>
          <p className="mt-1">Correct the details or attach a clearer document, then send it again.</p>
        </div>
      )}
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <fieldset className="sm:col-span-2">
          <legend className={label}>We are a</legend>
          <div className="mt-1.5 flex gap-2">
            {[
              ["school", "School"],
              ["institute", "Institute or coaching centre"],
            ].map(([value, text]) => (
              <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-4 py-2.5 text-[14px] font-semibold ${form.kind === value ? "border-[#1c47a8] bg-[#edf2fb]" : "border-[#cbd5e3]"}`}>
                <input type="radio" name="kind" value={value} checked={form.kind === value} onChange={set("kind")} className="accent-[#1c47a8]" />
                {text}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="sm:col-span-2">
          <span className={label}>Full name of the organisation</span>
          <input value={form.name} onChange={set("name")} className={field} placeholder="Green Valley International School" />
        </label>
        <label>
          <span className={label}>Country</span>
          <input value={form.country} onChange={set("country")} className={field} />
        </label>
        <label>
          <span className={label}>City</span>
          <input value={form.city} onChange={set("city")} className={field} />
        </label>
        <label>
          <span className={label}>Website</span>
          <input value={form.website} onChange={set("website")} className={field} placeholder="www.school.edu" />
        </label>
        <label>
          <span className={label}>Official email</span>
          <input type="email" value={form.officialEmail} onChange={set("officialEmail")} className={field} placeholder="name@school.edu" />
          <span className="mt-1 block text-[12px] text-[#5b6b86]">The organisation&rsquo;s own address. Gmail, Outlook and similar are not accepted.</span>
        </label>
        <label>
          <span className={label}>Your role</span>
          <input value={form.role} onChange={set("role")} className={field} placeholder="Head of Mathematics" />
        </label>
        <label>
          <span className={label}>Students who will use it (about)</span>
          <input value={form.students} onChange={set("students")} inputMode="numeric" className={field} />
        </label>
        <div className="sm:col-span-2">
          <span className={label}>Proof document</span>
          <label className="mt-1.5 flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[#9fb0c8] bg-[#f8fafd] px-4 py-4 hover:border-[#1c47a8]">
            <FileUp aria-hidden className="size-6 text-[#1c47a8]" />
            <span className="text-[14px]">
              <b>{file ? file.name : initial?.proofName ? `${initial.proofName} (attached)` : "Attach a PDF, PNG or JPG, up to 5 MB"}</b>
              <span className="block text-[12.5px] text-[#5b6b86]">A letter on the organisation&rsquo;s letterhead naming you, or its registration, affiliation or tax certificate.</span>
            </span>
            <input type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        <div className="sm:col-span-2">
          <button type="submit" disabled={busy} className={button.glass}>
            {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />}
            Send and get the email code
          </button>
          {error && <p role="alert" className="mt-3 rounded-lg bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">{error}</p>}
        </div>
      </form>
    </Panel>
  );
}
