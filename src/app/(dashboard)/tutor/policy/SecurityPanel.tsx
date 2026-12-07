"use client";

import { useState, useTransition } from "react";
import { Download, Laptop, LogOut } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, Spine, StatusDot, tutorButton } from "@/components/tutor";

import { downloadMyData, revokeDevice } from "../_lib/t5-actions";

type Device = {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  revoked: boolean;
};

/**
 * A browser string, shortened to the two things a person recognises.
 *
 * Not a user-agent parser dependency: the question this answers is "was that
 * me, on my phone, last Tuesday", and the browser plus the platform answers it.
 */
function describeAgent(agent: string | null): string {
  if (!agent) return "Unknown device";
  const platform = /iphone|ipad/i.test(agent)
    ? "iPhone or iPad"
    : /android/i.test(agent)
      ? "Android"
      : /mac os/i.test(agent)
        ? "Mac"
        : /windows/i.test(agent)
          ? "Windows"
          : /linux/i.test(agent)
            ? "Linux"
            : "Unknown device";
  const browser = /edg\//i.test(agent)
    ? "Edge"
    : /chrome|crios/i.test(agent)
      ? "Chrome"
      : /firefox|fxios/i.test(agent)
        ? "Firefox"
        : /safari/i.test(agent)
          ? "Safari"
          : "a browser";
  return `${platform} · ${browser}`;
}

export function SecurityPanel({ devices }: { devices: Device[] }) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const signOut = (sessionId: string) => {
    setError(null);
    setNote(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", sessionId);
      const answer = await revokeDevice(form);
      if (answer.ok) setNote(answer.message);
      else setError(answer.error);
    });
  };

  const download = () => {
    setError(null);
    setNote(null);
    start(async () => {
      const answer = await downloadMyData();
      if (!answer.ok) {
        setError(answer.error);
        return;
      }
      // Built in the browser from the JSON the action returned, so there is no
      // second route to get the scoping right on.
      const url = URL.createObjectURL(new Blob([answer.message], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `ibgram-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setNote("Downloaded. The file is JSON — your students, reviews, payouts and sign-ins.");
    });
  };

  return (
    <div className="flex flex-col gap-7">
      <Section
        label={`Where you are signed in · ${devices.filter((d) => !d.revoked).length}`}
        action={
          <button type="button" disabled={pending} onClick={download} {...tutorButton("ghost")}>
            <Download className="size-4" /> Download my data
          </button>
        }
      >
        {error && <InlineError>{error}</InlineError>}
        {note && !error && (
          <p role="status" className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
            {note}
          </p>
        )}

        {devices.length === 0 ? (
          <EmptyInvite title="No live sign-ins to show">
            We only keep sign-ins that have not expired. If this is empty, the only live one is the browser you are
            reading this in.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {devices.map((device, index) => (
                <li key={device.id} className={index > 0 ? "border-t" : ""} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
                  <Spine state={device.revoked ? "idle" : "active"}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                      <Laptop className="size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
                      <span className="min-w-0 flex-1 basis-[55%]">
                        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {describeAgent(device.userAgent)}
                        </span>
                        <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                          {device.ipAddress ?? "address not recorded"} · signed in{" "}
                          {new Date(device.createdAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      </span>
                      {device.revoked ? (
                        <StatusDot tone="idle" label="signed out" />
                      ) : (
                        <button type="button" disabled={pending} onClick={() => signOut(device.id)} {...tutorButton("ghost")}>
                          <LogOut className="size-4" /> Sign out
                        </button>
                      )}
                    </div>
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          Signing a device out does not delete the record of it. A security log that erases itself when you use it is
          not a security log.
        </p>
      </Section>
    </div>
  );
}
