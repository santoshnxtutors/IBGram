"use client";

import { useState } from "react";

import { EmptyInvite, InlineError, Panel, StatusDot, Timestamp, tutorButton } from "@/components/tutor";
import { saveBankDetails } from "../_lib/t1-actions";

/**
 * Bank details: typed once, encrypted on save, never shown again.
 *
 * The form is deliberately NOT prefilled from what is on file, because what is
 * on file is a mask and a ciphertext — there is nothing to prefill with, and
 * that is the feature. Changing details means typing them again, which is also
 * the only honest way to confirm a change was intended.
 *
 * `saveBankDetails` is a `"use server"` action. Importing one from a client
 * component is the RPC boundary and is fine; what would not be fine is value-
 * importing a `server-only` module here.
 */

type Account = {
  accountName: string;
  accountMask: string;
  ifsc: string;
  bankName: string | null;
  addedAt: Date | string | null;
};

const FIELD =
  "h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-base)] outline-none";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

export function BankDetails({ account, migrated }: { account: Account | null; migrated: boolean }) {
  const [onFile, setOnFile] = useState<Account | null>(account);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  if (!migrated) {
    return (
      <EmptyInvite title="Bank details are not switched on yet">
        The database migration for this section has not run. Nothing is lost — the form appears here as soon as it
        does, and your payouts are not affected in the meantime.
      </EmptyInvite>
    );
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await saveBankDetails({
        accountName: String(data.get("accountName") ?? ""),
        accountNumber: String(data.get("accountNumber") ?? ""),
        ifsc: String(data.get("ifsc") ?? ""),
        bankName: String(data.get("bankName") ?? ""),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // The action returns the mask it stored, so the confirmation below never
      // requires reading — let alone decrypting — the number back.
      setOnFile({
        accountName: result.accountName,
        accountMask: result.accountMask,
        ifsc: result.ifsc,
        bankName: result.bankName,
        addedAt: new Date(),
      });
      setEditing(false);
      setSaved(true);
    } catch {
      setError("We could not save those details. Please try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  if (onFile && !editing) {
    return (
      <Panel>
        <div className="flex flex-col gap-3 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <StatusDot tone="ok" label={saved ? "Saved — your details are encrypted" : "On file"} />
            <button type="button" onClick={() => setEditing(true)} {...tutorButton()}>
              Replace these details
            </button>
          </div>

          <dl className="grid grid-cols-1 gap-x-8 gap-y-2.5 sm:grid-cols-2">
            <Pair label="Account holder" value={onFile.accountName} />
            <Pair label="Account number" value={<span className="ac-num">{onFile.accountMask}</span>} />
            <Pair label="IFSC" value={<span className="ac-num">{onFile.ifsc}</span>} />
            <Pair label="Bank" value={onFile.bankName ?? "—"} />
          </dl>

          <p style={{ color: "var(--ac-ink-3)" }}>
            Added <Timestamp value={onFile.addedAt} />. We show only the last digits — the full number is encrypted
            and is not readable from this dashboard by you or by anyone at IB Gram.
          </p>
        </div>
      </Panel>
    );
  }

  return (
    <Panel>
      <form onSubmit={submit} className="flex flex-col gap-4 px-4 py-4">
        <p style={{ color: "var(--ac-ink-2)" }}>
          {onFile
            ? "Type the new details in full. We do not prefill this form — what is on file is encrypted, so there is nothing to show you."
            : "We need these before your first payout. They are encrypted the moment you save them and are never displayed again."}
        </p>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="accountName" label="Account holder's name" hint="Exactly as your bank has it.">
            <input id="accountName" name="accountName" required autoComplete="off" className={FIELD} style={FIELD_STYLE} />
          </Field>
          <Field id="accountNumber" label="Account number" hint="Digits only.">
            <input
              id="accountNumber"
              name="accountNumber"
              required
              inputMode="numeric"
              autoComplete="off"
              className={`${FIELD} ac-num`}
              style={FIELD_STYLE}
            />
          </Field>
          <Field id="ifsc" label="IFSC" hint="11 characters, like HDFC0001234.">
            <input
              id="ifsc"
              name="ifsc"
              required
              autoCapitalize="characters"
              autoComplete="off"
              maxLength={11}
              className={`${FIELD} ac-num uppercase`}
              style={FIELD_STYLE}
            />
          </Field>
          <Field id="bankName" label="Bank name" hint="Optional — it helps us spot a typo in the IFSC.">
            <input id="bankName" name="bankName" autoComplete="off" className={FIELD} style={FIELD_STYLE} />
          </Field>
        </div>

        {error && <InlineError>{error}</InlineError>}

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy} {...tutorButton("primary")}>
            {busy ? "Saving…" : onFile ? "Replace details" : "Save bank details"}
          </button>
          {onFile && (
            <button type="button" onClick={() => setEditing(false)} {...tutorButton()}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </Panel>
  );
}

function Pair({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="ac-section">{label}</dt>
      <dd className="mt-0.5 min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
        {value}
      </dd>
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      {children}
      <span style={{ color: "var(--ac-ink-3)" }}>{hint}</span>
    </div>
  );
}
