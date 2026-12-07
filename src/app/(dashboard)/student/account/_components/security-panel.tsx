"use client";

import { useState, useTransition } from "react";
import { Laptop, LogOut } from "lucide-react";

import { EmptyInvite, InlineError, Panel, StatusDot, studentButton } from "@/components/student";
import { describeDevice } from "@/lib/auth/new-device";
import { logoutCurrentUser } from "@/lib/auth/useCurrentUser";

import { revokeStudentDevice, signOutEverywhere } from "../security-actions";

export type SecurityDevice = {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** ISO string, so the date renders identically on server and client. */
  createdAt: string;
  revoked: boolean;
};

/** Where this account is signed in, with a sign-out per device and one for all. */
export function SecurityPanel({ devices }: { devices: SecurityDevice[] }) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const live = devices.filter((device) => !device.revoked).length;

  const signOut = (sessionId: string) => {
    setError(null);
    setNote(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", sessionId);
      const answer = await revokeStudentDevice(form);
      if (answer.ok) setNote(answer.message);
      else setError(answer.error);
    });
  };

  const everywhere = () => {
    if (!window.confirm("Sign out on every device, this one included? You will need to sign in again.")) return;
    setError(null);
    setNote(null);
    start(async () => {
      const answer = await signOutEverywhere();
      if (!answer.ok) {
        setError(answer.error);
        return;
      }
      // This browser's session is revoked too; clear its cookie and leave.
      await logoutCurrentUser().catch(() => undefined);
      window.location.href = "/login/";
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {error && <InlineError>{error}</InlineError>}
      {note && !error && (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
          {note}
        </p>
      )}

      {devices.length === 0 ? (
        <EmptyInvite title="No live sign-ins to show">
          We only list sign-ins that have not expired. If this is empty, the only live one is the browser you are
          reading this in.
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {devices.map((device, index) => (
              <li
                key={device.id}
                className={index > 0 ? "border-t" : ""}
                style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <Laptop aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
                  <span className="min-w-0 flex-1 basis-[55%]">
                    <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {describeDevice(device.userAgent)}
                    </span>
                    <span className="block truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      {device.ipAddress ?? "address not recorded"} · signed in {device.createdAt.slice(0, 10)}
                    </span>
                  </span>
                  {device.revoked ? (
                    <StatusDot tone="idle" label="signed out" />
                  ) : (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => signOut(device.id)}
                      aria-label={`Sign out ${describeDevice(device.userAgent)}`}
                      {...studentButton("ghost")}
                    >
                      <LogOut aria-hidden className="size-4" /> Sign out
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={pending || live === 0} onClick={everywhere} {...studentButton("ghost")}>
          Sign out everywhere
        </button>
        <p className="min-w-0 flex-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Signing a device out keeps the record of it, so you can still see where you signed in.
        </p>
      </div>
    </div>
  );
}
