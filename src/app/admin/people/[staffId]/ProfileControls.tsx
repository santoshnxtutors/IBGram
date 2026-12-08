"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { MediaPicker } from "../../_components/MediaPicker";
import type { ActionResult } from "../../_lib/staff-actions";
import { ReasonDialog } from "../../_ui/ReasonDialog";

/** Job title, manager and photo: one form, saved behind one reason. */
export function ProfileControls(props: {
  staffId: string;
  personLabel: string;
  jobTitle: string | null;
  reportsToId: string | null;
  photoUrl: string | null;
  managerOptions: Array<{ value: string; label: string }>;
  save: (form: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [jobTitle, setJobTitle] = useState(props.jobTitle ?? "");
  const [manager, setManager] = useState(props.reportsToId ?? "");
  const [photo, setPhoto] = useState(props.photoUrl ?? "");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const changed =
    jobTitle.trim() !== (props.jobTitle ?? "") || manager !== (props.reportsToId ?? "") || photo !== (props.photoUrl ?? "");

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("staffId", props.staffId);
    data.set("jobTitle", jobTitle);
    data.set("reportsToId", manager);
    data.set("photoUrl", photo);
    data.set("reason", reason);
    try {
      const result = await props.save(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setNotice(result.message ?? "Saved.");
      router.refresh();
    } catch {
      setError("That did not save. Try again, or check the server log.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="space-y-3 rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div>
        <h2 className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
          Profile
        </h2>
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Their job title, who they report to, and the photo shown beside their name.
        </p>
      </div>

      {notice && (
        <p role="status" className="font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)" }}>
          {notice}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="min-w-0">
          <span className={labelClass}>Job title</span>
          <input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={120} className={inputClass} />
        </label>
        <label className="min-w-0">
          <span className={labelClass}>Manager</span>
          <select value={manager} onChange={(e) => setManager(e.target.value)} className={inputClass}>
            <option value="">No manager</option>
            {props.managerOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <div className="min-w-0 sm:col-span-2">
          <MediaPicker label="Photo" currentUrl={photo || null} onChange={(_assetId, url) => setPhoto(url ?? "")} folder="staff" />
        </div>
      </div>

      <button
        type="button"
        disabled={!changed}
        onClick={() => {
          setNotice(null);
          setError(null);
          setOpen(true);
        }}
        className="rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40"
      >
        Save profile
      </button>

      <ReasonDialog
        open={open}
        title={`Update ${props.personLabel}'s profile`}
        detail="Saved with your reason on the audit trail."
        confirmLabel="Save profile"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </section>
  );
}

const inputClass =
  "mt-1 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const labelClass = "block text-[length:var(--ac-text-xs)] font-semibold text-[var(--ac-ink-2)]";
