"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Printer } from "lucide-react";

import { tutorButton } from "@/components/tutor";

import { raiseDisputeAction, savePayoutPreferencesAction } from "./t4-actions";

/**
 * The only two places a tutor types on the T4 surfaces, plus the print button.
 *
 * `"use client"`. It imports the two server actions — an RPC boundary, which
 * is allowed — and NOTHING else from `_lib`: `t4-data.ts` reaches
 * `import "server-only"` through Prisma, and a value import of it here would
 * return HTTP 500 for every page in this route group. Only `import type` may
 * ever cross that line, and nothing here needs even that: every figure arrives
 * as a pre-formatted string, because a `Prisma.Decimal` cannot be serialised
 * to a client component in the first place.
 */

type DisputeResult = Awaited<ReturnType<typeof raiseDisputeAction>>;
type PreferencesResult = Awaited<ReturnType<typeof savePayoutPreferencesAction>>;

const FIELD =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

function Label({ htmlFor, children, hint }: { htmlFor: string; children: React.ReactNode; hint?: string }) {
  return (
    <label htmlFor={htmlFor} className="flex flex-col gap-1.5">
      <span className="ac-section">{children}</span>
      {hint && (
        <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </span>
      )}
    </label>
  );
}

/**
 * The outcome of a server action, in place.
 *
 * `role="status"` for a success and `role="alert"` for a failure, because the
 * two are not equally urgent and a screen reader should not interrupt for the
 * good news.
 */
function Outcome({ result }: { result: DisputeResult | PreferencesResult | null }) {
  if (!result) return null;
  const good = result.ok;
  return (
    <p
      role={good ? "status" : "alert"}
      className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)]"
      style={{
        borderColor: good ? "var(--ac-ok)" : "var(--ac-danger)",
        background: good ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
        color: good ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {good ? result.message : result.error}{" "}
      {good && "href" in result && result.href ? (
        <Link href={result.href} className="font-semibold underline underline-offset-2">
          Open the thread
        </Link>
      ) : null}
    </p>
  );
}

export type DisputeRow = {
  rowId: string;
  earnedAt: string;
  student: string;
  subject: string;
  gross: string;
  commission: string;
  net: string;
  rate: string;
};

/**
 * "Query this line" on one ledger row.
 *
 * A native `<details>` disclosure, so the control costs nothing until it is
 * opened, needs no state of its own and is keyboard-reachable by default. The
 * row's own figures ride along as hidden fields and are quoted into the first
 * message — the thread then still says what was disputed even if the record is
 * corrected afterwards, which is exactly the case somebody will need to read.
 */
export function DisputeForm({ row }: { row: DisputeRow }) {
  const [result, submit, pending] = useActionState<DisputeResult | null, FormData>(
    (previous, formData) => raiseDisputeAction(previous, formData),
    null,
  );

  return (
    <details className="group min-w-0">
      <summary
        className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-[var(--ac-radius-sm)] px-2 text-[length:var(--ac-text-sm)] font-semibold"
        style={{ color: "var(--ac-ink-2)" }}
      >
        <span className="group-open:hidden">Query this line</span>
        <span className="hidden group-open:inline">Close</span>
      </summary>

      <form action={submit} className="mt-3 flex flex-col gap-3 border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
        <input type="hidden" name="rowId" value={row.rowId} />
        <input type="hidden" name="earnedAt" value={row.earnedAt} />
        <input type="hidden" name="student" value={row.student} />
        <input type="hidden" name="subject" value={row.subject} />
        <input type="hidden" name="gross" value={row.gross} />
        <input type="hidden" name="commission" value={row.commission} />
        <input type="hidden" name="net" value={row.net} />
        <input type="hidden" name="rate" value={row.rate} />

        <Label htmlFor={`summary-${row.rowId}`}>What looks wrong</Label>
        <input
          id={`summary-${row.rowId}`}
          name="summary"
          required
          maxLength={300}
          defaultValue=""
          placeholder="The amount is lower than I expected"
          className={FIELD}
          style={FIELD_STYLE}
        />

        <Label htmlFor={`detail-${row.rowId}`} hint="Finance sees this line's date, student, subject and every figure on it.">
          Tell finance what you expected
        </Label>
        <textarea
          id={`detail-${row.rowId}`}
          name="detail"
          required
          minLength={15}
          maxLength={4000}
          rows={4}
          className="w-full rounded-[var(--ac-radius-sm)] border p-3 text-[length:var(--ac-text-sm)]"
          style={FIELD_STYLE}
        />

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={pending} {...tutorButton("primary")}>
            {pending ? "Sending…" : "Send to finance"}
          </button>
          <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Opens a thread in your messages.
          </span>
        </div>

        <Outcome result={result} />
      </form>
    </details>
  );
}

export type PreferencesValues = {
  method: string;
  minimum: string;
  /** The id on file, masked. The field starts empty; leaving it empty keeps this. */
  upiMask: string | null;
};

/**
 * How you want to be paid.
 *
 * Three controls. The bank account is not one of them: it lives in
 * `TutorBankAccount` under AES-256-GCM and is edited at /tutor/settings, which
 * this form links to. Collecting it twice would mean a plaintext copy beside
 * an encrypted one, which is the same as having no encryption.
 */
export function PreferencesForm({ values }: { values: PreferencesValues }) {
  const [result, submit, pending] = useActionState<PreferencesResult | null, FormData>(
    (previous, formData) => savePayoutPreferencesAction(previous, formData),
    null,
  );

  return (
    <form action={submit} className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="method">Pay me by</Label>
          <select id="method" name="method" defaultValue={values.method} className={FIELD} style={FIELD_STYLE}>
            <option value="bank">Bank transfer</option>
            <option value="upi">UPI</option>
          </select>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="minimum" hint="Leave empty to be paid whatever is owed, however small.">
            Hold until it reaches
          </Label>
          <input
            id="minimum"
            name="minimum"
            type="text"
            inputMode="decimal"
            defaultValue={values.minimum}
            placeholder="2000"
            className={FIELD}
            style={FIELD_STYLE}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
          <Label
            htmlFor="upiId"
            hint={
              values.upiMask
                ? `On file: ${values.upiMask}. Leave empty to keep it. Only used when you have picked UPI above.`
                : "Only used when you have picked UPI above."
            }
          >
            UPI id
          </Label>
          <input
            id="upiId"
            name="upiId"
            defaultValue=""
            placeholder={values.upiMask ? "Type a new UPI id to replace it" : "name@bank"}
            autoComplete="off"
            className={FIELD}
            style={FIELD_STYLE}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Saving…" : "Save payout details"}
        </button>
      </div>

      <Outcome result={result} />
    </form>
  );
}

/**
 * Save this statement as a PDF.
 *
 * `window.print()` and a print stylesheet, not a PDF library: the browser
 * already has a typeset-to-PDF engine, it honours the tutor's own page size
 * and language, and it adds nothing to the bundle. The page itself is the
 * document — what prints is what they were reading.
 */
export function PrintButton({ label = "Save as PDF" }: { label?: string }) {
  return (
    <button type="button" onClick={() => window.print()} {...tutorButton("ghost", "print:hidden")}>
      <Printer className="size-4" aria-hidden /> {label}
    </button>
  );
}
