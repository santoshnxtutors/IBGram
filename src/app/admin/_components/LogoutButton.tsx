"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";

export function LogoutButton() {
  const [loading, setLoading] = useState(false);

  async function logout() {
    setLoading(true);
    try {
      await fetch("/admin/api/auth/logout/", { method: "POST", cache: "no-store", credentials: "same-origin" });
    } catch {
      // Swallowed deliberately: a network failure must not leave the button
      // stuck on "Signing out…" with the session still live. Navigating to the
      // login page re-checks the cookie server-side either way.
    } finally {
      window.location.href = "/admin/login";
    }
  }

  return (
    <button
      type="button"
      onClick={logout}
      disabled={loading}
      // The words are hidden on a phone, so the name has to live on the button.
      aria-label={loading ? "Signing out…" : "Sign out"}
      className="inline-flex h-9 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-sm)] font-semibold transition-colors disabled:opacity-60"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
    >
      <LogOut aria-hidden className="size-4" />
      <span className="hidden sm:inline">{loading ? "Signing out…" : "Sign out"}</span>
    </button>
  );
}
