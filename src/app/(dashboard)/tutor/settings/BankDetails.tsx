"use client";

import { useState } from "react";
import { Check } from "lucide-react";

import { EmptyInvite, Field, InlineError, Panel, Timestamp, tutorButton, tutorField } from "@/components/tutor";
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
        <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span
              className="inline-flex min-h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold"
              style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
            >
              <Check aria-hidden className="size-4" />
              {saved ? "Saved — your details are encrypted" : "On file"}
            </span>
            <button type="button" onClick={() => setEditing(true)} {...tutorButton()}>
              Replace these details
            </button>
          </div>

          <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
            <Pair label="Account holder" value={onFile.accountName} />
            <Pair label="Account number" value={<span className="tu-fig">{onFile.accountMask}</span>} />
            <Pair label="IFSC" value={<span className="tu-fig">{onFile.ifsc}</span>} />
            <Pair label="Bank" value={onFile.bankName ?? "—"} />
          </dl>

          <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            Added <Timestamp value={onFile.addedAt} />. We show only the last digits — the full number is encrypted
            and is not readable from this dashboard by you or by anyone at IB Gram.
          </p>
        </div>
      </Panel>
    );
  }

  return (
    <Panel>
      <form onSubmit={submit} className="flex flex-col gap-5 px-4 py-5 md:px-6">
        <p className="max-w-[64ch] text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
          {onFile
            ? "Type the new details in full. We do not prefill this form — what is on file is encrypted, so there is nothing to show you."
            : "We need these before your first payout. They are encrypted the moment you save them and are never displayed again."}
        </p>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field id="accountName" label="Account holder's name" hint="Exactly as your bank has it.">
            <input id="accountName" name="accountName" required autoComplete="off" {...tutorField()} />
          </Field>
          <Field id="accountNumber" label="Account number" hint="Digits only.">
            <input
              id="accountNumber"
              name="accountNumber"
              required
              inputMode="numeric"
              autoComplete="off"
              {...tutorField("tu-fig")}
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
              {...tutorField("tu-fig uppercase")}
            />
          </Field>
          <Field id="bankName" label="Bank name" hint="Optional — it helps us spot a typo in the IFSC.">
            <input id="bankName" name="bankName" autoComplete="off" {...tutorField()} />
          </Field>
        </div>

        {error && <InlineError>{error}</InlineError>}

        {/* The save sits on the right on a desktop and fills the row on a phone. */}
        <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end" style={{ borderColor: "var(--ac-line)" }}>
          {onFile && (
            <button type="button" onClick={() => setEditing(false)} {...tutorButton("ghost", "w-full sm:w-auto")}>
              Cancel
            </button>
          )}
          <button type="submit" disabled={busy} {...tutorButton("primary", "w-full sm:w-auto")}>
            {busy ? "Saving…" : onFile ? "Replace details" : "Save bank details"}
          </button>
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
