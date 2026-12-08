"use client";

import Link from "next/link";
import { useActionState, useEffect, useState, useSyncExternalStore } from "react";

import { tokenFromLocation } from "@/app/(marketing)/reset-password/ResetPasswordForm";

import { setStaffPasswordAction, type SetPasswordState } from "./actions";

const noSubscription = () => () => {};

export function SetPasswordForm() {
  const [state, formAction, pending] = useActionState<SetPasswordState, FormData>(setStaffPasswordAction, null);
  // As /reset-password does: read on the client (`#token=`, or `?token=` from
  // links already mailed), then taken off the address bar and the history entry.
  // Cached on first read, so clearing the address bar below does not lose it.
  const [read] = useState(() => {
    let cached: string | undefined;
    return () => (cached ??= tokenFromLocation(globalThis.location));
  });
  const token = useSyncExternalStore(noSubscription, read, () => null);

  useEffect(() => {
    read();
    const { pathname, search, hash } = window.location;
    if (search || hash) window.history.replaceState(null, "", pathname);
  }, [read]);

  // The server has no token to judge, so it renders nothing and hydration matches.
  if (token === null) return null;

  return (
    <section
      className="space-y-4 rounded-[var(--ac-radius)] border p-6"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div>
        <h1 className="font-semibold" style={{ fontSize: "var(--ac-text-lg)", color: "var(--ac-ink)" }}>
          Set your console password
        </h1>
        <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          Choose the password you will use to sign in to the IB Gram console. Setting it signs you out everywhere.
        </p>
      </div>

      {state?.ok ? (
        <div className="space-y-3">
          <p role="status" className="font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ok)" }}>
            {state.message}
          </p>
          <Link
            href="/admin/login/"
            className="inline-block rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 font-bold text-white"
            style={{ fontSize: "var(--ac-text-xs)" }}
          >
            Go to sign in
          </Link>
        </div>
      ) : !token ? (
        <p role="alert" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)" }}>
          This link is incomplete. Open it again from the email, or ask an admin to send a new one.
        </p>
      ) : (
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="token" value={token} />
          <label className="block">
            <span className={labelClass}>New password</span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={200}
              className={inputClass}
            />
          </label>
          <label className="block">
            <span className={labelClass}>Type it again</span>
            <input
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={200}
              className={inputClass}
            />
          </label>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>At least 12 characters.</p>
          {state && !state.ok && (
            <p role="alert" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-danger)" }}>
              {state.message}
            </p>
          )}
          <button
            type="submit"
            disabled={pending}
            className="rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 font-bold text-white disabled:opacity-40"
            style={{ fontSize: "var(--ac-text-xs)" }}
          >
            {pending ? "Saving…" : "Set password"}
          </button>
        </form>
      )}
    </section>
  );
}

const inputClass =
  "mt-1 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const labelClass = "block text-[length:var(--ac-text-xs)] font-semibold text-[var(--ac-ink-2)]";
