"use client";

import { useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";

import { joinAction } from "@/app/licences/actions";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import { loginPath } from "@/lib/return-to";

import { button } from "./suite/parts";

export function JoinButton({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setBusy(true);
    setError(null);
    const result = await joinAction(token).catch(() => null);
    if (result?.ok) return void (window.location.href = result.href);
    if (result && "signIn" in result && result.signIn) return void (window.location.href = result.signIn);
    setError(result?.error ?? "We could not reach our server. Try again.");
    setBusy(false);
  }

  return (
    <>
      <button type="button" onClick={join} disabled={busy} className={`${button.glass} mt-6 w-full py-3`}>
        {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        {busy ? "Joining…" : "Join and open the course"}
        {!busy && <ArrowRight aria-hidden className="size-4" />}
      </button>
      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">
          {error}
        </p>
      )}
    </>
  );
}

/** Wrong account: sign out, then sign in again straight back to this link. */
export function SwitchAccountButton({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await logoutCurrentUser().catch(() => undefined);
        window.location.href = loginPath(`/join/${token}/`);
      }}
      className={`${button.quiet} mt-3`}
    >
      {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
      Sign in with another email
    </button>
  );
}
