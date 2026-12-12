"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import {
  markPaidAction,
  recordManualPaymentAction,
  requestRefundAction,
  syncPaymentAction,
  type MoneyActionResult,
} from "../_lib/payment-actions";
import { saveMonthlyInvoiceEmailAction, sendInvoicesAction } from "../_lib/invoice-mail-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * The parts of the payments ledger that change something.
 *
 * The table itself is server-rendered; these three controls are the only client
 * code on the page. What is deliberate:
 *
 *   1. **Nothing is computed from the clock or from a Decimal here.** Amounts
 *      arrive as text the server already formatted, and the amount the operator
 *      types travels as a STRING to the action, which parses it with
 *      `toMoney`. Parsing it in the browser would mean a float decided what
 *      got written.
 *   2. **Both money actions go through ReasonDialog**, which holds the same
 *      8-character floor the server enforces — so nobody meets a 422 they
 *      cannot interpret, and nothing fires from a single click.
 *   3. **The method list arrives as a prop.** `_lib/payments.ts` is
 *      `server-only`, so a second copy of the vocabulary here would drift from
 *      the one the action validates against.
 */

type Option = { value: string; label: string };

const FIELD = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

function Message({ result }: { result: MoneyActionResult | null }) {
  if (!result) return null;
  const ok = result.ok;
  return (
    <p
      role="status"
      className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
      style={{
        background: ok ? "var(--ac-ok-50)" : "var(--ac-danger-50)",
        color: ok ? "var(--ac-ok)" : "var(--ac-danger)",
        fontSize: "var(--ac-text-xs)",
      }}
    >
      {ok ? result.message : result.error}
    </p>
  );
}

function Quiet({
  children,
  onClick,
  disabled,
  tone,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="h-8 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
      style={{
        borderColor: "var(--ac-line-strong)",
        color: tone === "danger" ? "var(--ac-danger)" : "var(--ac-ink-2)",
        background: "var(--ac-surface)",
      }}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Record an off-platform payment                                             */
/* -------------------------------------------------------------------------- */

export function RecordPaymentPanel({
  methods,
  currencies,
  tutors,
  defaultCurrency = "INR",
}: {
  methods: Option[];
  currencies: string[];
  tutors: Option[];
  defaultCurrency?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [form, setForm] = useState({
    amount: "",
    currency: defaultCurrency,
    method: methods[0]?.value ?? "bank_transfer",
    reference: "",
    customerName: "",
    customerEmail: "",
    customerPhone: "",
    tutorId: "",
    note: "",
  });

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const ready =
    form.amount.trim() !== "" &&
    form.reference.trim() !== "" &&
    form.customerName.trim() !== "" &&
    form.customerEmail.trim() !== "" &&
    form.customerPhone.trim() !== "";

  async function confirmed(reason: string) {
    setBusy(true);
    setDialogError(null);
    const outcome = await recordManualPaymentAction({ ...form, reason });
    setBusy(false);
    setResult(outcome);
    if (!outcome.ok) {
      // Kept open so the typed reason is not lost along with the explanation.
      setDialogError(outcome.error);
      return;
    }
    setOpen(false);
    setForm((current) => ({ ...current, amount: "", reference: "", note: "" }));
    router.refresh();
  }

  return (
    <details className="rounded-[var(--ac-radius)] border" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <summary className="cursor-pointer px-4 py-3 font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
        Record an off-platform payment
      </summary>
      <div className="space-y-3 border-t px-4 py-4" style={{ borderColor: "var(--ac-line)" }}>
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          For money that arrived by bank transfer, cash or cheque. The reference makes the row unique, so the
          same transfer cannot be recorded twice.
        </p>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Amount">
            <input
              value={form.amount}
              onChange={set("amount")}
              inputMode="decimal"
              placeholder="12500.00"
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={FIELD}
            />
          </Field>
          <Field label="Currency">
            <select value={form.currency} onChange={set("currency")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD}>
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Method">
            <select value={form.method} onChange={set("method")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD}>
              {methods.map((method) => (
                <option key={method.value} value={method.value}>
                  {method.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Bank / transaction reference">
            <input
              value={form.reference}
              onChange={set("reference")}
              placeholder="NEFT N221104471"
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={FIELD}
            />
          </Field>
          <Field label="Payer's name">
            <input value={form.customerName} onChange={set("customerName")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD} />
          </Field>
          <Field label="Payer's email">
            <input
              value={form.customerEmail}
              onChange={set("customerEmail")}
              type="email"
              placeholder="parent@example.com"
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={FIELD}
            />
          </Field>
          <Field label="Payer's phone">
            <input value={form.customerPhone} onChange={set("customerPhone")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD} />
          </Field>
          {/* A div, not Field's <label>: the picker's menu renders inside its
              wrapper, and a click on the menu's padding would reach the label
              and toggle the picker shut. */}
          <div>
            <span className="mb-1 block font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
              Tutor (optional)
            </span>
            <SearchSelect
              label="Tutor (optional)"
              value={form.tutorId}
              onChange={(tutorId) => setForm((current) => ({ ...current, tutorId }))}
              options={[...tutors, { value: "", label: "Not for a specific tutor", pinned: true }]}
              placeholder="Not for a specific tutor"
              searchPlaceholder={`Search ${tutors.length} tutors by name`}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={FIELD}
              menuClassName={AC_MENU}
            />
          </div>
          <Field label="What was bought (optional)">
            <input value={form.note} onChange={set("note")} placeholder="10 IB Physics HL sessions" className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD} />
          </Field>
        </div>

        <button
          type="button"
          onClick={() => {
            setDialogError(null);
            setOpen(true);
          }}
          disabled={!ready || busy}
          className="h-9 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          Record payment
        </button>
        <Message result={result} />
      </div>

      <ReasonDialog
        open={open}
        tone="normal"
        title="Record this payment off-platform"
        detail="It will be written as paid, with its ledger entries, exactly like a gateway payment. Say where the money came from and how you know it arrived."
        confirmLabel="Record payment"
        busy={busy}
        error={dialogError}
        onCancel={() => setOpen(false)}
        onConfirm={confirmed}
      />
    </details>
  );
}

/* -------------------------------------------------------------------------- */
/* Email every invoice in a date range                                        */
/* -------------------------------------------------------------------------- */

/** The saved monthly email, already worded by the server. */
export type MonthlyInvoiceEmail = {
  enabled: boolean;
  recipients: string;
  copy: "user" | "owner";
  nextRun: string;
  lastRun: string | null;
};

export function SendInvoicesPanel({
  defaultFrom = "",
  defaultTo = "",
  monthly,
}: {
  defaultFrom?: string;
  defaultTo?: string;
  monthly: MonthlyInvoiceEmail;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);
  const [form, setForm] = useState({ from: defaultFrom, to: defaultTo, recipients: monthly.recipients, copy: "user", message: "" });

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const ready = form.from !== "" && form.to !== "" && form.recipients.trim() !== "";

  async function send() {
    setBusy(true);
    setResult(null);
    setResult(await sendInvoicesAction(form));
    setBusy(false);
  }

  return (
    <details className="rounded-[var(--ac-radius)] border" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <summary className="cursor-pointer px-4 py-3 font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
        Send invoices by email
      </summary>
      <div className="space-y-3 border-t px-4 py-4" style={{ borderColor: "var(--ac-line)" }}>
        <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Every paid invoice between the two dates goes out in one email, each attached as its own PDF, with a summary
          and totals in the email itself.
        </p>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="From">
            <input type="date" value={form.from} onChange={set("from")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD} />
          </Field>
          <Field label="To">
            <input type="date" value={form.to} onChange={set("to")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD} />
          </Field>
          <Field label="Invoice type">
            <select value={form.copy} onChange={set("copy")} className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2" style={FIELD}>
              <option value="user">User invoice (full tax invoice)</option>
              <option value="owner">Owner invoice (internal copy)</option>
            </select>
          </Field>
        </div>
        <Field label="Send to (separate up to 5 addresses with commas)">
          <input
            type="text"
            inputMode="email"
            value={form.recipients}
            onChange={set("recipients")}
            placeholder="accounts@example.com"
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={FIELD}
          />
        </Field>
        <Field label="Email message (optional)">
          <textarea
            value={form.message}
            onChange={set("message")}
            rows={4}
            maxLength={5000}
            placeholder="Hi, please find attached the invoices for this period."
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={FIELD}
          />
        </Field>
        <button
          type="button"
          onClick={() => void send()}
          disabled={!ready || busy}
          className="h-9 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          {busy ? "Sending…" : "Send invoices"}
        </button>
        <Message result={result} />
      </div>
      <MonthlyInvoiceEmailForm monthly={monthly} />
    </details>
  );
}

function MonthlyInvoiceEmailForm({ monthly }: { monthly: MonthlyInvoiceEmail }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);
  const [form, setForm] = useState({ enabled: monthly.enabled, recipients: monthly.recipients, copy: monthly.copy });

  async function save() {
    setBusy(true);
    setResult(null);
    const outcome = await saveMonthlyInvoiceEmailAction(form);
    setResult(outcome);
    setBusy(false);
    if (outcome.ok) router.refresh();
  }

  return (
    <div className="space-y-3 border-t px-4 py-4" style={{ borderColor: "var(--ac-line)" }}>
      <p className="font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
        Monthly automatic email
      </p>
      <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(event) => setForm((current) => ({ ...current, enabled: event.target.checked }))}
          className="size-4"
        />
        On the 1st of every month, email all of last month&apos;s invoices to these addresses
      </label>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="md:col-span-2">
          <Field label="Send to (up to 5, separated by commas)">
            <input
              type="text"
              inputMode="email"
              value={form.recipients}
              onChange={(event) => setForm((current) => ({ ...current, recipients: event.target.value }))}
              placeholder="accounts@example.com"
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={FIELD}
            />
          </Field>
        </div>
        <Field label="Invoice type">
          <select
            value={form.copy}
            onChange={(event) => setForm((current) => ({ ...current, copy: event.target.value === "owner" ? "owner" : "user" }))}
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
            style={FIELD}
          >
            <option value="user">User invoice (full tax invoice)</option>
            <option value="owner">Owner invoice (internal copy)</option>
          </select>
        </Field>
      </div>
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        The email text is written for you: the month, how many invoices and the total collected, with every invoice
        attached as a PDF.{" "}
        {monthly.enabled ? `Next automatic email: ${monthly.nextRun}.` : "It is off."}
        {monthly.lastRun && ` Last run: ${monthly.lastRun}`}
      </p>
      <button
        type="button"
        onClick={() => void save()}
        disabled={busy || (form.enabled && form.recipients.trim() === "")}
        className="h-9 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-xs)] font-bold disabled:opacity-40"
        style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
      >
        {busy ? "Saving…" : "Save monthly email"}
      </button>
      <Message result={result} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Per-row: mark paid, request a refund                                       */
/* -------------------------------------------------------------------------- */

export function PaymentRowActions({
  paymentId,
  orderId,
  status,
  amountLabel,
  remainingLabel,
  refundable,
  mayRecord,
  mayRefund,
}: {
  paymentId: string;
  orderId: string;
  status: string;
  amountLabel: string;
  /** Already formatted by the server — this component never touches a Decimal. */
  remainingLabel: string;
  refundable: boolean;
  mayRecord: boolean;
  mayRefund: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"paid" | "refund" | null>(null);
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");

  async function confirmed(reason: string) {
    setBusy(true);
    setDialogError(null);
    const outcome =
      asking === "paid"
        ? await markPaidAction({ paymentId, reference, reason })
        : await requestRefundAction({ paymentId, amount, reason });
    setBusy(false);
    setResult(outcome);
    if (!outcome.ok) {
      setDialogError(outcome.error);
      return;
    }
    setAsking(null);
    setAmount("");
    router.refresh();
  }

  const showMarkPaid = mayRecord && status !== "paid";
  const showRefund = mayRefund && status === "paid" && refundable;

  if (!showMarkPaid && !showRefund) {
    return (
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {status === "paid" && !refundable ? "Fully refunded" : "—"}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {showMarkPaid && (
        <>
          <input
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Reference (optional)"
            aria-label={`Bank reference for ${orderId}`}
            className="h-8 w-full rounded-[var(--ac-radius-sm)] border px-2"
            style={{ ...FIELD, fontSize: "var(--ac-text-xs)" }}
          />
          <Quiet
            disabled={busy}
            onClick={() => {
              setDialogError(null);
              setAsking("paid");
            }}
          >
            Mark paid
          </Quiet>
        </>
      )}

      {showRefund && (
        <>
          <input
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            inputMode="decimal"
            placeholder={`Up to ${remainingLabel}`}
            aria-label={`Refund amount for ${orderId}`}
            className="h-8 w-full rounded-[var(--ac-radius-sm)] border px-2"
            style={{ ...FIELD, fontSize: "var(--ac-text-xs)" }}
          />
          <Quiet
            tone="danger"
            disabled={busy || amount.trim() === ""}
            onClick={() => {
              setDialogError(null);
              setAsking("refund");
            }}
          >
            Request refund
          </Quiet>
        </>
      )}

      <Message result={result} />

      <ReasonDialog
        open={asking !== null}
        tone={asking === "refund" ? "danger" : "normal"}
        title={asking === "refund" ? `Request a refund on ${orderId}` : `Mark ${orderId} paid`}
        detail={
          asking === "refund"
            ? `Up to ${remainingLabel} is still refundable. The request goes to the approvals queue — somebody else has to approve it before any money moves.`
            : `You are recording that ${amountLabel} arrived even though the gateway never confirmed it. The ledger entries are written with it.`
        }
        confirmLabel={asking === "refund" ? "Request refund" : "Mark paid"}
        busy={busy}
        error={dialogError}
        onCancel={() => setAsking(null)}
        onConfirm={confirmed}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Re-read one payment from the gateway                                       */
/* -------------------------------------------------------------------------- */

/**
 * The button that replaced a side effect.
 *
 * `/admin/payments/[orderId]` called `syncPayment` while rendering, so merely
 * opening the page — or letting Next prefetch the link on hover — called
 * Razorpay, wrote the payment row and posted its ledger group, all behind
 * `money.view` and with nothing recording who caused it.
 *
 * Now the operator asks for it. It is rendered only for `payments.record`,
 * which is the capability the action itself enforces; the flag here decides
 * whether to draw a control, never whether the action is allowed.
 */
export function GatewaySyncButton({ orderId, mayRecord }: { orderId: string; mayRecord: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MoneyActionResult | null>(null);

  if (!mayRecord) return null;

  return (
    <div>
      <Quiet
        disabled={busy}
        onClick={() => {
          void (async () => {
            setBusy(true);
            const outcome = await syncPaymentAction({ orderId });
            setBusy(false);
            setResult(outcome);
            // Refresh even on a no-change answer: the row may have moved for
            // another reason while this page was open.
            if (outcome.ok) router.refresh();
          })();
        }}
      >
        {busy ? "Asking the gateway…" : "Re-check with gateway"}
      </Quiet>
      <Message result={result} />
    </div>
  );
}
