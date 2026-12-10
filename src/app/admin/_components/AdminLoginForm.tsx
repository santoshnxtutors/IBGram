"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2, Lock, ShieldCheck } from "lucide-react";

const RESEND_SECONDS = 60;

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { response, json: await response.json().catch(() => ({})) };
}

export function AdminLoginForm() {
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Set once the password is accepted: the masked inbox the code went to.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [status, setStatus] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [resending, setResending] = useState(false);
  const codeStep = sentTo !== null;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function startOver(message = "") {
    setSentTo(null);
    setCode("");
    setStatus("");
    setCooldown(0);
    setError(message);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const { response, json } = await postJson("/admin/api/auth/login/", {
        username: form.get("username"),
        password: form.get("password"),
        remember: form.get("remember") === "on",
      });
      if (!response.ok) {
        setError(json.error || "Login failed.");
        setLoading(false);
        return;
      }
      if (json.otpRequired) {
        const inbox = json.sentTo || "your admin email";
        setSentTo(inbox);
        setStatus(`We emailed a 6-digit code to ${inbox}. It expires in 10 minutes.`);
        setCooldown(RESEND_SECONDS);
        setLoading(false);
        return;
      }
      window.location.href = json.redirectTo || "/admin/dashboard";
    } catch {
      setError("Could not reach the admin login service. Refresh and try again.");
      setLoading(false);
    }
  }

  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const { response, json } = await postJson("/admin/api/auth/otp/", { code });
      if (response.ok) {
        window.location.href = json.redirectTo || "/admin/dashboard";
        return;
      }
      setLoading(false);
      if (json.restart) {
        startOver(json.error || "Sign in again.");
        return;
      }
      setCode("");
      setError(json.error || "That code did not work.");
    } catch {
      setError("Could not reach the admin login service. Refresh and try again.");
      setLoading(false);
    }
  }

  async function resend() {
    setResending(true);
    setError("");
    try {
      const { response, json } = await postJson("/admin/api/auth/otp/resend/", {});
      if (response.ok) {
        setStatus(`We emailed a new code to ${json.sentTo || sentTo}. Only the newest code works.`);
        setCooldown(RESEND_SECONDS);
      } else if (json.restart) {
        startOver(json.error || "Sign in again.");
      } else {
        if (json.retryAfter) setCooldown(json.retryAfter);
        setError(json.error || "Could not send a new code.");
      }
    } catch {
      setError("Could not reach the admin login service. Refresh and try again.");
    }
    setResending(false);
  }

  return (
    <form onSubmit={codeStep ? verify : submit} className="w-full max-w-md rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-6 text-left backdrop-blur-xl">
      <div className="mb-6 flex items-center gap-3">
        <div className="grid size-12 place-items-center rounded-lg bg-[var(--ac-navy-500)] text-white">
          <ShieldCheck className="size-6" />
        </div>
        <div>
          <p className="text-xs font-black uppercase tracking-[0.2em] text-[var(--ac-ok)]">IB Gram secure admin</p>
          <h1 className="text-2xl font-black text-[var(--ac-ink)]">{codeStep ? "Check your email" : "Sign in"}</h1>
        </div>
      </div>

      {/* Mounted from the start so screen readers announce it when the code goes out. */}
      <p id="admin-login-status" aria-live="polite" className={status ? "mb-4 text-sm font-semibold leading-6 text-[var(--ac-ink-2)]" : undefined}>
        {status}
      </p>

      {codeStep ? (
        <label className="mb-4 block">
          <span className="mb-2 block text-sm font-bold text-[var(--ac-ink-2)]">6-digit code</span>
          <input
            name="code"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            title="The 6 digits from the email"
            required
            autoFocus
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "admin-login-status admin-login-error" : "admin-login-status"}
            className="h-11 w-full rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 text-lg font-black tracking-[0.4em] text-[var(--ac-ink)] outline-none ring-[var(--ac-azure-500)] focus:ring-2"
          />
        </label>
      ) : (
        <>
          <label className="mb-4 block">
            <span className="mb-2 block text-sm font-bold text-[var(--ac-ink-2)]">Username</span>
            <input
              name="username"
              autoComplete="username"
              className="h-11 w-full rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 text-sm font-semibold text-[var(--ac-ink)] outline-none ring-[var(--ac-azure-500)] placeholder:text-[var(--ac-ink-3)] focus:ring-2"
              placeholder="Enter username"
              required
            />
          </label>

          <label className="mb-4 block">
            <span className="mb-2 block text-sm font-bold text-[var(--ac-ink-2)]">Password</span>
            <span className="relative block">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--ac-ink-3)]" />
              <input
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                className="h-11 w-full rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] pl-9 pr-11 text-sm font-semibold text-[var(--ac-ink)] outline-none ring-[var(--ac-azure-500)] placeholder:text-[var(--ac-ink-3)] focus:ring-2"
                placeholder="Enter password"
                required
              />
              <button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-[var(--ac-ink-2)] hover:bg-[var(--ac-azure-50)] hover:text-[var(--ac-ink)]">
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                <span className="sr-only">{showPassword ? "Hide password" : "Show password"}</span>
              </button>
            </span>
          </label>

          <label className="mb-5 flex items-center gap-2 text-sm font-semibold text-[var(--ac-ink-2)]">
            <input name="remember" type="checkbox" className="size-4 rounded border-[var(--ac-line)] bg-[var(--ac-surface-2)] accent-emerald-300" />
            Keep me signed in for up to 12 hours
          </label>
        </>
      )}

      {error && (
        <div id="admin-login-error" role="alert" className="mb-4 rounded-lg border border-[var(--ac-danger)] bg-[var(--ac-danger-50)] p-3 text-sm font-bold text-[var(--ac-danger)]">
          {error}
        </div>
      )}

      <button type="submit" disabled={loading} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--ac-navy-500)] px-4 text-sm font-black text-white transition hover:bg-[var(--ac-navy-700)] focus:outline-none focus:ring-2 focus:ring-[var(--ac-azure-500)] disabled:opacity-60">
        {loading && <Loader2 className="size-4 animate-spin" />}
        {codeStep ? "Verify and continue" : "Continue"}
      </button>

      {codeStep && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm font-bold">
          <button type="button" onClick={resend} disabled={cooldown > 0 || resending} className="text-[var(--ac-navy-500)] underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-[var(--ac-ink-3)] disabled:no-underline">
            {cooldown > 0 ? `Resend code in ${cooldown}s` : resending ? "Sending…" : "Resend code"}
          </button>
          <button type="button" onClick={() => startOver()} className="text-[var(--ac-ink-2)] underline-offset-4 hover:text-[var(--ac-ink)] hover:underline">
            Use a different account
          </button>
        </div>
      )}
    </form>
  );
}
