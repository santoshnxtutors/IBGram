"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { MediaPicker } from "../../_components/MediaPicker";
import type { ActionResult } from "../../_lib/staff-actions";
import { ReasonDialog } from "../../_ui/ReasonDialog";

type Action = (form: FormData) => Promise<ActionResult>;

/**
 * Name and job title, then manager and photo: two actions with two rules
 * (anyone may correct their own name; the reporting line follows the
 * hierarchy), saved behind one reason dialog.
 */
export function ProfileControls(props: {
  staffId: string;
  personLabel: string;
  isSelf: boolean;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  reportsToId: string | null;
  photoUrl: string | null;
  managerOptions: Array<{ value: string; label: string }>;
  saveName: Action;
  /** Absent when the viewer may fix the name but not the reporting line, as on their own record. */
  saveProfile?: Action;
}) {
  const { saveProfile } = props;
  const router = useRouter();
  const [firstName, setFirstName] = useState(props.firstName ?? "");
  const [lastName, setLastName] = useState(props.lastName ?? "");
  const [jobTitle, setJobTitle] = useState(props.jobTitle ?? "");
  const [manager, setManager] = useState(props.reportsToId ?? "");
  const [photo, setPhoto] = useState(props.photoUrl ?? "");
  const [pending, setPending] = useState<{ title: string; confirmLabel: string; save: Action; fields: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const nameChanged =
    firstName.trim() !== (props.firstName ?? "") ||
    lastName.trim() !== (props.lastName ?? "") ||
    jobTitle.trim() !== (props.jobTitle ?? "");
  const profileChanged = manager !== (props.reportsToId ?? "") || photo !== (props.photoUrl ?? "");

  async function confirm(reason: string) {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("staffId", props.staffId);
    for (const [key, value] of Object.entries(pending.fields)) data.set(key, value);
    data.set("reason", reason);
    try {
      const result = await pending.save(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPending(null);
      setNotice(result.message ?? "Saved.");
      router.refresh();
    } catch {
      setError("That did not save. Try again, or check the server log.");
    } finally {
      setBusy(false);
    }
  }

  function ask(next: NonNullable<typeof pending>) {
    setNotice(null);
    setError(null);
    setPending(next);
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
          {props.isSelf
            ? "Your name and job title, as everyone in the console sees them."
            : "Their name and job title, who they report to, and the photo shown beside their name."}
        </p>
      </div>

      {notice && (
        <p role="status" className="font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)" }}>
          {notice}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="min-w-0">
          <span className={labelClass}>First name</span>
          <input value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={80} className={inputClass} />
        </label>
        <label className="min-w-0">
          <span className={labelClass}>Last name</span>
          <input value={lastName} onChange={(e) => setLastName(e.target.value)} maxLength={80} className={inputClass} />
        </label>
        <label className="min-w-0">
          <span className={labelClass}>Job title</span>
          <input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={120} className={inputClass} />
        </label>
      </div>
      <button
        type="button"
        disabled={!nameChanged || !firstName.trim()}
        onClick={() =>
          ask({
            title: props.isSelf ? "Update your name and job title" : `Update ${props.personLabel}'s name and job title`,
            confirmLabel: "Save name",
            save: props.saveName,
            fields: { firstName, lastName, jobTitle },
          })
        }
        className={buttonClass}
      >
        Save name
      </button>

      {saveProfile && (
        <>
          <div className="grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2" style={{ borderColor: "var(--ac-line)" }}>
            <div className="min-w-0">
              <label>
                <span className={labelClass}>Manager</span>
                <select
                  value={manager}
                  onChange={(e) => setManager(e.target.value)}
                  aria-describedby="manager-hint"
                  className={inputClass}
                >
                  <option value="">No manager</option>
                  {props.managerOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {/* The list is filtered by managerRefusal; say so, or a missing name looks like a bug. */}
              <p id="manager-hint" className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Only people more senior than them, and never someone who reports to them.
              </p>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <MediaPicker label="Photo" currentUrl={photo || null} onChange={(_assetId, url) => setPhoto(url ?? "")} folder="staff" />
            </div>
          </div>
          <button
            type="button"
            disabled={!profileChanged}
            onClick={() =>
              ask({
                title: `Update ${props.personLabel}'s manager and photo`,
                confirmLabel: "Save profile",
                save: saveProfile,
                // The name form owns the job title; it travels here unchanged
                // because updateProfileAction writes all three fields.
                fields: { jobTitle: props.jobTitle ?? "", reportsToId: manager, photoUrl: photo },
              })
            }
            className={buttonClass}
          >
            Save profile
          </button>
        </>
      )}

      <ReasonDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        detail="Saved with your reason on the audit trail."
        confirmLabel={pending?.confirmLabel ?? "Save"}
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setPending(null);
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
const buttonClass =
  "rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40";
