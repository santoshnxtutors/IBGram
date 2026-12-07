"use client";

import { useState } from "react";

import {
  CONTROL,
  FIELD,
  NOTE,
  PANEL,
  useReasonedAction,
  type Person,
} from "../packages/MoneyControls";
import { createInvoiceAction, issueInvoiceAction, voidInvoiceAction } from "../_lib/invoice-actions";

/**
 * Issue, void, raise, print.
 *
 * Issuing and voiding both go through the reason dialog: an issued invoice is
 * a demand a customer will act on, and a voided one is a cancellation an
 * auditor will ask about. Neither is a thing to do by brushing a button on a
 * list of fifty rows.
 */

/** A no-op in print, a real control on screen. */
export function PrintButton() {
  return (
    <button
      type="button"
      className="invoice-noprint"
      style={{ ...CONTROL, height: "30px" }}
      onClick={() => window.print()}
    >
      Print / Save as PDF
    </button>
  );
}

export function InvoiceRowActions({
  invoiceId,
  number,
  status,
}: {
  invoiceId: string;
  number: string;
  status: string;
}) {
  const { ask, dialog, message, working } = useReasonedAction();

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      {status === "draft" && (
        <button
          type="button"
          style={CONTROL}
          disabled={working}
          onClick={() =>
            ask({
              title: `Issue invoice ${number}`,
              detail:
                "This marks the invoice as issued and stamps today as its issue date. It becomes a demand for money that a student or tutor can be chased over, so it cannot be issued twice.",
              confirmLabel: "Issue it",
              tone: "normal",
              fields: { id: invoiceId },
              action: issueInvoiceAction,
            })
          }
        >
          Issue
        </button>
      )}

      {(status === "draft" || status === "issued") && (
        <button
          type="button"
          style={CONTROL}
          disabled={working}
          onClick={() =>
            ask({
              title: `Void invoice ${number}`,
              detail:
                "The invoice is marked void and the number is kept, pointing at a row that says it was cancelled. A hole in an invoice sequence is the first thing an auditor asks about, so nothing is deleted.",
              confirmLabel: "Void it",
              fields: { id: invoiceId },
              action: voidInvoiceAction,
            })
          }
        >
          Void
        </button>
      )}

      {message}
      {dialog}
    </span>
  );
}

/**
 * Raise an invoice.
 *
 * A disclosure, for the same reason the package form is one: this screen is
 * read far more often than it is written to, and a form above the table pushes
 * the balances below the fold.
 *
 * The number is NOT a field. It is derived and settled by the database's
 * unique index, because a number somebody can type is a number two people can
 * type the same.
 */
export function NewInvoiceForm({
  kinds,
  students,
  tutors,
  packages,
}: {
  /**
   * Passed in rather than imported from `@/lib/packages/invoice`.
   *
   * That module reaches `@/lib/money/decimal` for `invoiceTotal`, which
   * imports `@prisma/client` — and a client component that imports Prisma
   * pulls the whole engine into the browser bundle, where it cannot run. The
   * list has one definition either way; only the delivery route changes.
   */
  kinds: readonly string[];
  students: Person[];
  tutors: Person[];
  packages: Person[];
}) {
  const { ask, dialog, message, working } = useReasonedAction();
  const [fields, setFields] = useState({
    kind: "tuition",
    studentId: "",
    tutorId: "",
    packageId: "",
    amount: "",
    tax: "0",
    dueAt: "",
    notes: "",
  });

  const set = (key: keyof typeof fields) => (event: { target: { value: string } }) =>
    setFields((current) => ({ ...current, [key]: event.target.value }));

  const ready = Boolean((fields.studentId || fields.tutorId) && fields.amount);

  return (
    <details style={{ marginBottom: "12px" }}>
      <summary
        style={{ ...CONTROL, height: "30px", display: "inline-flex", alignItems: "center", listStyle: "none" }}
      >
        Raise an invoice
      </summary>

      <div style={{ ...PANEL, padding: "12px", maxWidth: "48rem" }}>
        <span style={NOTE}>
          Raised as a draft and numbered automatically. An invoice records a demand for money, so
          nothing is written to the ledger here — the cash was booked when the payment or the package
          was recorded.
        </span>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <select aria-label="Kind" style={FIELD} value={fields.kind} onChange={set("kind")}>
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
          <select aria-label="Student" style={FIELD} value={fields.studentId} onChange={set("studentId")}>
            <option value="">Student…</option>
            {students.map((person) => (
              <option key={person.id} value={person.id}>
                {person.label}
              </option>
            ))}
          </select>
          <select aria-label="Tutor" style={FIELD} value={fields.tutorId} onChange={set("tutorId")}>
            <option value="">Tutor…</option>
            {tutors.map((person) => (
              <option key={person.id} value={person.id}>
                {person.label}
              </option>
            ))}
          </select>
          <select aria-label="Package" style={FIELD} value={fields.packageId} onChange={set("packageId")}>
            <option value="">No package</option>
            {packages.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </select>
          <input
            // Text with a decimal keypad, not `type="number"`: `toMoney` wants
            // the digits the operator typed, not whatever a browser's spinner
            // decided they meant.
            inputMode="decimal"
            aria-label="Amount before tax"
            placeholder="Amount (net)"
            style={FIELD}
            value={fields.amount}
            onChange={set("amount")}
          />
          <input
            inputMode="decimal"
            aria-label="Tax"
            placeholder="Tax"
            style={FIELD}
            value={fields.tax}
            onChange={set("tax")}
          />
          <input type="date" aria-label="Due date" style={FIELD} value={fields.dueAt} onChange={set("dueAt")} />
          <input
            aria-label="Notes"
            placeholder="Notes"
            style={{ ...FIELD, minWidth: "14rem" }}
            value={fields.notes}
            onChange={set("notes")}
          />
        </div>

        <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            style={{ ...CONTROL, height: "30px" }}
            disabled={working || !ready}
            onClick={() =>
              ask({
                title: "Raise this invoice",
                detail:
                  "It is created as a draft with the next free number. Issuing it is a separate, logged step, so nothing reaches a customer from this click.",
                confirmLabel: "Raise the draft",
                tone: "normal",
                fields,
                action: createInvoiceAction,
              })
            }
          >
            Create draft
          </button>
          {message}
        </span>
      </div>
      {dialog}
    </details>
  );
}
