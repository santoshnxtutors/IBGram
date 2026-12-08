"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";
import { runJobNowAction, setJobPausedAction, type JobActionResult } from "./actions";

type Mode = "pause" | "resume" | "run";

const BUTTON = "rounded-[var(--ac-radius-sm)] border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold";
const BUTTON_STYLE = { borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-500)", background: "var(--ac-surface)" };

const COPY: Record<Mode, { title: (label: string) => string; detail: string; confirm: string }> = {
  pause: {
    title: (label) => `Pause ${label}`,
    detail: "The tick skips this job until somebody resumes it. Your reason goes on the audit row.",
    confirm: "Pause",
  },
  resume: {
    title: (label) => `Resume ${label}`,
    detail: "The job runs again from the next tick, every five minutes.",
    confirm: "Resume",
  },
  run: {
    title: (label) => `Run ${label} now`,
    detail: "Runs one pass right away, outside the clock. The job is idempotent, so a pass the tick also makes changes nothing twice.",
    confirm: "Run now",
  },
};

/** Pause, resume and run-now for one scheduled job — only the controls the registry allows. */
export function JobControls({
  jobKey,
  label,
  pausable,
  runnable,
  paused,
}: {
  jobKey: string;
  label: string;
  pausable: boolean;
  runnable: boolean;
  paused: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!pausable && !runnable) {
    return (
      <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        Clock only
      </span>
    );
  }

  async function confirm(reason: string) {
    if (!mode) return;
    setBusy(true);
    setError(null);
    let result: JobActionResult;
    try {
      result =
        mode === "run"
          ? await runJobNowAction({ key: jobKey, reason })
          : await setJobPausedAction({ key: jobKey, paused: mode === "pause", reason });
    } catch {
      setBusy(false);
      setError("That did not go through. Nothing was changed.");
      return;
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDone(result.message);
    setMode(null);
    router.refresh();
  }

  const open = (next: Mode) => {
    setError(null);
    setDone(null);
    setMode(next);
  };

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {pausable && (
        <button type="button" className={BUTTON} style={BUTTON_STYLE} onClick={() => open(paused ? "resume" : "pause")}>
          {paused ? "Resume" : "Pause"}
        </button>
      )}
      {runnable && !paused && (
        <button type="button" className={BUTTON} style={BUTTON_STYLE} onClick={() => open("run")}>
          Run now
        </button>
      )}
      {done && (
        <span role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {done}
        </span>
      )}
      {error && !mode && (
        <span role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </span>
      )}
      <ReasonDialog
        open={mode !== null}
        title={mode ? COPY[mode].title(label) : ""}
        detail={mode ? COPY[mode].detail : ""}
        confirmLabel={mode ? COPY[mode].confirm : "Confirm"}
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setMode(null);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </span>
  );
}
