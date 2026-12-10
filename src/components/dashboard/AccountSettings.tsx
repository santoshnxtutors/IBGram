"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Trash2 } from "lucide-react";
import { Field, InlineError, Panel, tutorButton, tutorField } from "@/components/tutor";
import { changePassword, setPassword } from "@/lib/tutor/profile";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";

const REASONS = [
  "I no longer need it",
  "I found what I needed elsewhere",
  "Privacy concerns",
  "Too many calls or messages",
  "Something did not work for me",
  "Other",
];

const heading = "text-[length:var(--ac-text-lg)] font-semibold";

/**
 * Change password and permanently delete the account, for students and tutors.
 *
 * Shared by /tutor/settings and /student/account rather than copied into each:
 * a second "delete my account" is a second place for that flow to go wrong.
 * Both pages own their title and section label, so this renders the forms and
 * nothing around them — a heading here is a second title on the page.
 *
 * Built on the tutor primitives and the --ac tokens (light-only), which both
 * portals load; the marketing site's shadcn kit does not belong in either.
 */
export function AccountSettings({ showDelete = true }: { showDelete?: boolean } = {}) {
  return (
    <div className="space-y-6">
      <ChangePasswordCard />
      {/* Tutors schedule deletion with a 30-day window from their own panel. */}
      {showDelete && <DeleteAccountCard />}
    </div>
  );
}

function ChangePasswordCard() {
  const { user, refresh } = useCurrentUser();
  // Google sign-ups have a random password they never saw: let them set one without it.
  const settingFirst = user?.passwordSet === false;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next.length < 10) return setError("New password must be at least 10 characters.");
    if (next !== confirm) return setError("New password and confirmation do not match.");
    setBusy(true);
    try {
      if (settingFirst) await setPassword(next);
      else await changePassword(current, next);
      setDone(true);
      setCurrent("");
      setNext("");
      setConfirm("");
      if (settingFirst) refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change your password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="p-4 md:p-5">
      <h3 className={heading} style={{ color: "var(--ac-ink)" }}>
        {settingFirst ? "Set a password" : "Change password"}
      </h3>
      {settingFirst && (
        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          You signed up with Google. Set a password to also log in with your email ({user?.email}) and password.
        </p>
      )}
      {done && (
        <div
          role="status"
          className="mt-4 flex items-center gap-2 rounded-[var(--ac-radius)] border px-4 py-3 text-[length:var(--ac-text-sm)] font-medium"
          style={{ borderColor: "var(--ac-ok)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
        >
          <CheckCircle2 className="size-4 shrink-0" />
          <span className="min-w-0">Password saved. You can now log in with your email and this password.</span>
        </div>
      )}
      {error && <InlineError className="mt-4">{error}</InlineError>}
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
        {!settingFirst && (
          <Field id="current" label="Current password">
            <input id="current" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} {...tutorField()} autoComplete="current-password" required />
          </Field>
        )}
        <Field id="next" label="New password">
          <input id="next" type="password" value={next} onChange={(e) => setNext(e.target.value)} {...tutorField()} autoComplete="new-password" minLength={10} required />
        </Field>
        <Field id="confirm" label="Confirm new password">
          <input id="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} {...tutorField()} autoComplete="new-password" minLength={10} required />
        </Field>
        <div>
          <button type="submit" disabled={busy} {...tutorButton("primary", "min-h-11")}>
            {busy ? "Saving…" : settingFirst ? "Set password" : "Update password"}
          </button>
        </div>
      </form>
    </Panel>
  );
}

function DeleteAccountCard() {
  const { user } = useCurrentUser();
  const isTutor = user?.accountType === "tutor";
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [typed, setTyped] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = reason && understood && typed === "DELETE";

  const remove = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/account/delete/", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: typed, reason, feedback }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? "Could not delete your account.");
      // Hard navigation: the session is gone, so every gated view must reset.
      window.location.href = "/?account=deleted";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete your account.");
      setBusy(false);
    }
  };

  const danger = { color: "var(--ac-danger)" } as const;

  return (
    <div id="delete-account" className="scroll-mt-20">
      <Panel className="p-4 md:p-5">
        <h3 className={`${heading} flex items-center gap-2`} style={danger}>
          <Trash2 className="size-5 shrink-0" /> Delete account
        </h3>
        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Permanently delete your IB Gram account
          {isTutor ? ", your tutor profile and its public page on the Find a Tutor directory" : " and your student profile"}, together
          with all your demo requests and bookings. This cannot be undone.
        </p>

        {!open ? (
          <button type="button" onClick={() => setOpen(true)} {...tutorButton("ghost", "mt-4 min-h-11")} style={{ ...tutorButton("ghost").style, ...danger, borderColor: "var(--ac-danger)" }}>
            Delete my account
          </button>
        ) : (
          <div
            className="mt-4 flex flex-col gap-4 rounded-[var(--ac-radius)] border p-4"
            style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)" }}
          >
            <div className="flex items-start gap-2 text-[length:var(--ac-text-sm)] font-semibold" style={danger}>
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">Before you go: tell us why you are leaving, then confirm.</span>
            </div>

            <Field id="reason" label="Why are you deleting your account? *">
              <select id="reason" value={reason} onChange={(e) => setReason(e.target.value)} {...tutorField()}>
                <option value="">Choose a reason…</option>
                {REASONS.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </Field>

            <Field id="feedback" label="Anything we could have done better? (optional)">
              <textarea
                id="feedback"
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                maxLength={1000}
                {...tutorField("h-auto min-h-[80px] resize-none py-2")}
              />
            </Field>

            <label className="flex items-start gap-2.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 size-4 shrink-0" />
              <span className="min-w-0">
                I understand my account{isTutor ? ", tutor profile" : ""} and bookings will be permanently deleted and cannot be recovered.
              </span>
            </label>

            <Field id="typed" label="Type DELETE to confirm">
              <input id="typed" value={typed} onChange={(e) => setTyped(e.target.value)} {...tutorField()} autoComplete="off" placeholder="DELETE" />
            </Field>

            {error && <InlineError>{error}</InlineError>}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={remove}
                disabled={!ready || busy}
                className={tutorButton("primary", "min-h-11 disabled:opacity-50").className}
                style={{ background: "var(--ac-danger)", borderColor: "var(--ac-danger)", color: "var(--ac-ink-on-fill)" }}
              >
                {busy ? "Deleting…" : "Permanently delete account"}
              </button>
              <button type="button" onClick={() => setOpen(false)} disabled={busy} {...tutorButton("ghost", "min-h-11")}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
