"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";

const INPUT =
  "h-7 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";

/**
 * Mint a login for a catalog tutor that has none.
 *
 * `prefillEmail` arrives empty unless the viewer may already read the address —
 * the server decides, because prefilling for everyone would put the real email
 * back in the page source, which is the whole thing the masked column beside
 * this one prevents.
 *
 * Minting a login holds `access.manage`, which is reason-gated: the server
 * answers 422 without a written reason, so the ReasonDialog comes first and the
 * POST carries what was typed.
 */
export function CreateLoginForm({
  tutorId,
  name,
  prefillEmail,
}: {
  tutorId: string;
  name: string;
  prefillEmail: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(prefillEmail);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function create(reason: string) {
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/admin/api/tutor-applications/${tutorId}/login/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, reason }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string; emailed?: boolean } | null;
      if (!response.ok) throw new Error(body?.error ?? "Could not create login.");
      setConfirming(false);
      if (body?.emailed) {
        // The row leaves this table on refresh, so the only thing left to say
        // is the one case that needs a human: the credentials never went out.
        router.refresh();
        return;
      }
      // An unsent credentials email is NOT a success — it leaves somebody with
      // an account they cannot reach — so it is held in warn tone rather than
      // disappearing with the row.
      setNotice(`Login created (${email}), but the email could NOT be sent. Share the password yourself.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create login.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex flex-col gap-1.5">
      <span className="flex flex-wrap items-center gap-1.5">
        <label className="sr-only" htmlFor={`email-${tutorId}`}>
          Login email for {name}
        </label>
        <input
          id={`email-${tutorId}`}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="tutor@email.com"
          className={`${INPUT} w-[10rem]`}
        />
        <label className="sr-only" htmlFor={`password-${tutorId}`}>
          Initial password for {name}
        </label>
        <input
          id={`password-${tutorId}`}
          type="text"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="initial password (10+)"
          className={`${INPUT} w-[10rem]`}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            setNotice(null);
            setConfirming(true);
          }}
          className="inline-flex h-7 items-center rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-50"
          style={{
            borderColor: "var(--ac-navy-500)",
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
          }}
        >
          {busy ? "Creating…" : "Create login"}
        </button>
      </span>
      {notice && (
        <span role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
          {notice}
        </span>
      )}
      {error && (
        <span role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </span>
      )}
      <ReasonDialog
        open={confirming}
        title={`Create a login for ${name}`}
        detail={`They will be able to sign in as a tutor at ${email || "the address above"} immediately.`}
        confirmLabel="Create login"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={create}
      />
    </span>
  );
}
