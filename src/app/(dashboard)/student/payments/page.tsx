import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertCircle, CheckCircle2, Clock3, type LucideIcon } from "lucide-react";

import {
  EmptyInvite,
  InvoiceRow,
  Money,
  NotMigrated,
  PackageCard,
  PageTitle,
  Panel,
  ParentBand,
  Ref,
  Section,
  StatusDot,
  TrackMeter,
  formatMoney,
  studentButton,
  type DotTone,
  type InvoiceStatus,
} from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { prisma } from "@/lib/db";
import { ORDER_ID_RE, syncPayment } from "@/lib/razorpay";
import { settleInvoicePayment } from "@/lib/student/invoice-payment";
import { CheckoutError, packageQuote } from "@/lib/student/checkout";
import {
  canOpen,
  childView,
  loadChildren,
  loadStudentMoney,
  loadStudentPackageTerms,
  payableOnline,
  REFUND_WORDS,
  VIEW_SCOPES,
} from "@/lib/student/payments";

import { PackageActions, type RenewalQuote } from "./_components/package-actions";
import { PayForChild } from "./_components/pay-for-child";
import { PayInvoiceButton } from "./_components/pay-invoice";
import { refundPolicy } from "./policy";

/**
 * Payments (studentplan.md §5, Phases S0 and S5).
 *
 * The sixth destination, and the one that did not exist: gap G3 — "cannot see
 * what was paid, what was bought, sessions remaining, or download an invoice".
 * A parent who has sent money and has no page to look at it on phones the
 * office, which is a support cost and a trust cost at once.
 *
 * S0 built the shape and the reads. S5 adds the writes into the slots it left:
 * Razorpay Checkout over the dashboard on each package, a refund request that
 * is a written record, and a linked parent renewing from their own login.
 *
 * A server component on purpose. Money is read with the viewer's own id on the
 * server and never through a client fetch: there is no student-facing payments
 * API, and the right way to not build one is to not need one. The only client
 * code on the page is the two controls that genuinely need state, and they
 * reach the database through a server action that re-derives every figure.
 *
 * ## A parent's view of a child (`?child=`)
 *
 * A linked parent opens a child's Payments with `?child=<id>` and pays from
 * their own login (§S5: "parent's card, student's package"). Who that may be is
 * `childView` over `loadChildren` — the family rules' answer for the `money`
 * scope, the same rule the Classes page asks — and nothing on this page widens
 * it: an id it refuses renders the refusal and no data at all, not even a
 * name. The child's packages carry `PayForChild` instead of `PackageActions`,
 * because the refund half of those controls writes to a thread only the child
 * is in.
 *
 * The parent's OWN page lists what they paid for a child as well. Their card
 * was charged, so "Payments made" counts it and the history row names whose
 * lessons it bought.
 *
 * ## One clock
 *
 * `now` is read once, here, and passed down. A refund deadline and a due date
 * on the same screen must be judged against the same instant, and a
 * presentational component that reads its own `Date.now()` is a component that
 * cannot be tested.
 */
export const dynamic = "force-dynamic";

/**
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/** An invoice's state as a word and a dot. The word carries it; the dot is the glance. */
const INVOICE_STATUS: Record<string, { word: string; tone: DotTone }> = {
  paid: { word: "Paid", tone: "ok" },
  issued: { word: "Due", tone: "info" },
  // Voided: cancelled, not refunded. A refund is a payment's state, not an invoice's.
  void: { word: "Cancelled", tone: "idle" },
};

const PAYMENT_STATUS: Record<string, InvoiceStatus> = {
  paid: "paid",
  success: "paid",
  pending: "due",
  failed: "failed",
  refunded: "refunded",
};

/**
 * What `/payment/?order_id=…` is FOR, per status — it is one page that
 * re-reads the order from Razorpay and then shows the receipt, the pending
 * notice, or Razorpay's own words for why the attempt failed. Labelling every
 * row "Receipt" would send a student with a failed payment looking for a
 * document that does not exist.
 */
const ORDER_ACTION: Record<string, string> = {
  paid: "Receipt",
  success: "Receipt",
  pending: "Finish paying",
  failed: "Why it failed",
  refunded: "Receipt",
};

/** The banner back from Checkout, headline then line: a renewal's, on `?paid=`. */
const RENEWAL_BACK = {
  paid: ["Payment received — thank you", "Your sessions are added below and the invoice is in your history."],
  pending: ["Payment is being confirmed", "Your bank has not confirmed it yet. Refresh in a minute; nothing is charged twice."],
  failed: ["The payment did not go through", "Nothing was charged. Press Renew to try again."],
} as const;

/** An invoice's Pay now, on `?invoicePaid=`: it adds no sessions, and there is no Renew on an invoice. */
const INVOICE_BACK: Record<keyof typeof RENEWAL_BACK, readonly [string, string]> = {
  paid: ["Payment received — thank you", "The receipt is in the payment history below."],
  pending: ["Payment is being confirmed", "Your bank has not confirmed it yet. Refresh in a minute, before trying to pay again."],
  failed: ["The payment did not go through", "Nothing was charged. Press Pay now on the invoice to try again."],
};

/** The look of the banner back from Checkout. Its words stay in the two tables above. */
const BACK_LOOK: Record<keyof typeof RENEWAL_BACK, { icon: LucideIcon; tint: string; mark: string }> = {
  paid: { icon: CheckCircle2, tint: "var(--ac-ok-50)", mark: "var(--ac-ok)" },
  pending: { icon: Clock3, tint: "var(--ac-surface-2)", mark: "var(--ac-navy-500)" },
  failed: { icon: AlertCircle, tint: "var(--ac-danger-50)", mark: "var(--ac-danger)" },
};

/** Payment history rows shown before "Show all". */
const HISTORY_SHOWN = 5;

const day = (value: Date | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(value)
    : null;

/**
 * A big money figure: the digits in the display face, the currency sign
 * smaller beside them, as on a statement. Same digits `Money` prints.
 */
function Figure({ amount, currency }: { amount: number; currency: string }) {
  const text = formatMoney(amount, currency);
  const sign = /^[^\d-]*/.exec(text)?.[0] ?? "";
  return (
    <span className="whitespace-nowrap">
      {sign && <span className="mr-1 text-[0.55em] font-semibold">{sign.trim()}</span>}
      {text.slice(sign.length)}
    </span>
  );
}

/** A status as a word chip: never colour alone. */
function StatusChip({ word, tone }: { word: string; tone: DotTone }) {
  return (
    <span
      className="inline-flex min-h-7 items-center rounded-full px-2.5 text-[length:var(--ac-text-sm)] font-semibold"
      style={{ background: "var(--ac-surface-2)" }}
    >
      <StatusDot tone={tone} label={word} />
    </span>
  );
}

/**
 * What renewing this package would cost, or null.
 *
 * The same `packageQuote` the server action re-runs when the button is
 * pressed, from the same row, so the price on the button is the price charged.
 * It is called here rather than in the client so the figure is on screen
 * before anything is clicked — a Pay button that reveals its amount only in
 * the gateway's sheet is how a student ends up paying for a different package
 * than the one they thought they were renewing.
 *
 * A `CheckoutError` means the stored rate cannot be charged in its own
 * currency — a data error, not a sale. It returns null, the card shows no
 * Renew button, and nothing invented takes its place.
 */
/** A refund's state as a dot colour. */
function refundTone(status: string): "ok" | "warn" | "danger" | "idle" {
  if (status === "settled" || status === "approved" || status === "processing") return "ok";
  if (status === "declined" || status === "failed") return "danger";
  return "warn";
}

function renewalQuote(pkg: {
  sessionsTotal: number;
  ratePerSession: string;
  currency: string;
}): RenewalQuote | null {
  try {
    const quote = packageQuote({
      sessions: pkg.sessionsTotal,
      ratePerSession: pkg.ratePerSession,
      currency: pkg.currency,
    });
    return { total: quote.total, currency: quote.currency, sessions: quote.sessions };
  } catch (error) {
    if (error instanceof CheckoutError) return null;
    throw error;
  }
}

export default async function StudentPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const params = await searchParams;
  /**
   * The usual visit, the viewer's own page and not a return from Checkout,
   * reads the money alongside the households instead of after them. Whose
   * money it is cannot depend on the households then: given no children,
   * `childView` refuses every id but the viewer's own.
   */
  const ownVisit =
    typeof params.paid !== "string" &&
    typeof params.invoicePaid !== "string" &&
    !childView(user.id, params.child, [], VIEW_SCOPES.money).refused;
  const [children, ownMoney] = await Promise.all([
    loadChildren(user.id),
    ownVisit ? Promise.all([loadStudentMoney(user.id), loadStudentPackageTerms(user.id)]) : null,
  ]);
  const { child, refused } = childView(user.id, params.child, children, VIEW_SCOPES.money);

  if (refused) {
    /**
     * Refused with nothing: no name, no figure, and the same sentence for a
     * child who is not this viewer's and an id that is nobody's, so the page
     * cannot be used to find out which ids are real.
     */
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Payments" />
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            That is not one of your children
          </p>
          <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
            You see a child&apos;s payments only while you are a parent or guardian in their household. Nothing about
            any other account is on this page.
          </p>
          <div className="mt-3.5">
            <Link href="/student/payments" {...studentButton("ghost")}>
              Back to your payments
            </Link>
          </div>
        </Panel>
      </div>
    );
  }

  const { policy, configured } = refundPolicy();
  // Whose money is on screen. Every read below is keyed to it, and it is the
  // viewer unless the family rules have just said otherwise.
  const studentId = child?.studentId ?? user.id;
  const childName = child ? (child.name ?? "your child") : null;
  // The children this viewer may pay for, for the way in below.
  const payable = children.filter((row) => canOpen(row, VIEW_SCOPES.money));

  // Back from Razorpay Checkout (`?paid=<order>` from a renewal,
  // `?invoicePaid=<order>` from an invoice): settle the order here, in the
  // dashboard, before reading the packages so the new one is on screen.
  const invoiceOrder = typeof params.invoicePaid === "string" ? params.invoicePaid : null;
  const paid = await settleReturn(invoiceOrder ?? (typeof params.paid === "string" ? params.paid : null), user.id);
  const banner = paid && (invoiceOrder ? INVOICE_BACK : RENEWAL_BACK)[paid];

  // Already read above on the usual visit, where `studentId` is the viewer.
  const [money, terms] =
    ownMoney ?? (await Promise.all([loadStudentMoney(studentId), loadStudentPackageTerms(studentId)]));

  /**
   * One clock for the page, taken by the loader at the moment it read the
   * rows — not a second `Date.now()` here, which `react-hooks/purity` forbids
   * in a component and which would in any case be a different instant from
   * the one the packages were read at.
   */
  const now = terms.now;

  // Keyed lookups, so the card's display fields and the controls' terms come
  // from the same package without a nested find per row.
  const termsById = new Map(terms.packages.map((row) => [row.id, row]));
  const requestByPackage = new Map(terms.requests.map((row) => [row.packageId, row]));

  const active = money.packages.filter((row) => row.status === "active");
  const unpaid = money.invoices.filter((row) => row.status === "issued");

  // The Balance card's figures, from the rows already on the page.
  const sessionsTotal = active.reduce((sum, row) => sum + Math.max(0, row.sessionsTotal), 0);
  const firstEnd = active
    .map((row) => row.expiresAt)
    .filter((value): value is Date => value !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  // Owed per currency: two currencies are never added into one figure.
  const owed = new Map<string, number>();
  for (const row of unpaid) {
    const value = Number(row.total);
    if (Number.isFinite(value)) owed.set(row.currency, (owed.get(row.currency) ?? 0) + value);
  }
  const byDue = [...unpaid].sort(
    (a, b) => (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER),
  );
  /**
   * The one orange Pay now on the page: the invoice due soonest that can be
   * paid online. It sits in the Balance card, so its row below does not repeat
   * it — every payable invoice still has exactly one Pay now.
   */
  const featured = byDue.find((row) => payableOnline(row)) ?? null;
  const nextDue = byDue[0]?.dueAt ?? null;

  const historyRow = (row: (typeof money.payments)[number]) => (
    <li key={row.id}>
      <InvoiceRow
        reference={row.orderId}
        when={day(row.paidAt ?? row.createdAt)}
        amount={row.amount}
        currency={row.currency}
        status={PAYMENT_STATUS[row.status] ?? "due"}
        detail={
          [
            row.paidFor && `For ${row.paidFor}`,
            row.bought,
            row.tutorName,
            row.note,
            row.method,
            row.refund && (REFUND_WORDS[row.refund.status] ?? `Refund ${row.refund.status}`),
          ]
            .filter(Boolean)
            .join(" · ") || undefined
        }
        action={
          /**
           * The result page re-reads the real status from Razorpay and
           * renders the downloadable invoice. It needs no session, so this is
           * also the link to forward to whoever paid.
           */
          row.href ? (
            <Link href={row.href} {...studentButton("ghost")}>
              {row.actionLabel ?? "Details"}
            </Link>
          ) : (
            <a href={`/payment/?order_id=${row.orderId}`} {...studentButton("ghost")}>
              {ORDER_ACTION[row.status] ?? "Details"}
            </a>
          )
        }
      />
    </li>
  );

  const BackIcon = paid ? BACK_LOOK[paid].icon : null;

  return (
    <div className="flex flex-col gap-8">
      {banner && paid && BackIcon && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-[var(--ac-radius)] px-4 py-4 sm:px-5"
          style={{ background: BACK_LOOK[paid].tint }}
        >
          <BackIcon aria-hidden className="mt-0.5 size-5 shrink-0" style={{ color: BACK_LOOK[paid].mark }} />
          <div className="min-w-0">
            <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              {banner[0]}
            </p>
            <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
              {banner[1]}
            </p>
          </div>
        </div>
      )}
      {/* Whose money is on screen, before anything else on it. Renders nothing
          when the viewer is looking at their own. */}
      <ParentBand
        childName={childName}
        switcher={
          child ? (
            <Link href="/student/payments" {...studentButton("ghost")}>
              Your own payments
            </Link>
          ) : undefined
        }
      />

      <PageTitle
        title="Payments"
        lede={
          child
            ? `What ${childName} has bought, what's left and what's owed. Renew on your own card.`
            : "What you've bought, what's left and what's owed. Every invoice saves as a PDF."
        }
        actions={
          child && canOpen(child, VIEW_SCOPES.classes) ? (
            <Link href={`/student/schedule?child=${encodeURIComponent(child.studentId)}`} {...studentButton("ghost")}>
              Their classes
            </Link>
          ) : undefined
        }
      />

      {/* A parent's way in to each child's payments. Only children the family
          rules give this viewer the money scope on are listed. */}
      {!child && payable.length > 0 && (
        <Section label="Paying for a child">
          <Panel className="p-5">
            <p className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
              You are a parent or guardian in their household, so you can see their packages and renew them
              from your own login — your card, their sessions.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {payable.map((row) => (
                <Link
                  key={row.studentId}
                  href={`/student/payments?child=${encodeURIComponent(row.studentId)}`}
                  {...studentButton("ghost", "max-w-[16rem]")}
                >
                  <span className="min-w-0 truncate">{row.name ?? "Unnamed account"}</span>
                </Link>
              ))}
            </div>
          </Panel>
        </Section>
      )}

      {!money.migrated ? (
        <NotMigrated what="Payments" />
      ) : (
        <>
          {/**
           * The Balance card: the two figures this page is opened for, and the
           * one orange button. Two columns only where each half has room —
           * the rail takes 248px from 768px up.
           */}
          <section id="balance" aria-labelledby="balance-heading" className="scroll-mt-28">
            <h2 id="balance-heading" className="sr-only">
              Balance
            </h2>
            <Panel className="grid sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
              <div className="min-w-0 p-5 sm:p-6">
                <p className="font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                  Sessions left
                </p>
                <p className="st-display mt-1.5 flex flex-wrap items-baseline gap-x-2 leading-none" style={{ color: "var(--ac-navy-900)" }}>
                  <span className="text-[2.5rem] font-bold sm:text-[2.75rem]">{money.sessionsLeft}</span>
                  {sessionsTotal > 0 && (
                    <span className="text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                      of {sessionsTotal}
                    </span>
                  )}
                </p>
                {sessionsTotal > 0 && <TrackMeter className="mt-4" value={money.sessionsLeft} max={sessionsTotal} />}
                <p className="ac-num mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  {active.length === 0
                    ? "No active package yet."
                    : money.sessionsLeft === 0
                      ? "None left. Renew below so your classes carry on."
                      : active.length === 1
                        ? firstEnd
                          ? `On one package. Use them by ${day(firstEnd)}.`
                          : "On one package."
                        : `Across ${active.length} packages.${firstEnd ? ` The first ends ${day(firstEnd)}.` : ""}`}
                </p>
              </div>

              <div
                className="min-w-0 border-t p-5 sm:border-l sm:border-t-0 sm:p-6 md:border-l-0 md:border-t lg:border-l lg:border-t-0"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <p className="font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                  To pay
                </p>
                {owed.size === 0 ? (
                  <>
                    <p className="st-display mt-1.5 text-[2rem] font-bold leading-none" style={{ color: "var(--ac-navy-900)" }}>
                      Nothing due
                    </p>
                    <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      {money.invoices.length > 0 ? "Every invoice is paid." : "Invoices appear here when they are issued."}
                    </p>
                  </>
                ) : (
                  <>
                    <p
                      className="st-display mt-1.5 text-[2.5rem] font-bold leading-none sm:text-[2.75rem]"
                      style={{ color: "var(--ac-navy-900)" }}
                    >
                      {[...owed].map(([currency, amount], index) => (
                        <span key={currency}>
                          {index > 0 && " + "}
                          <Figure amount={amount} currency={currency} />
                        </span>
                      ))}
                    </p>
                    <p className="ac-num mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      {unpaid.length === 1 ? "1 invoice" : `${unpaid.length} invoices`}
                      {nextDue && ` · ${unpaid.length === 1 ? "due" : "next due"} ${day(nextDue)}`}
                    </p>
                    {featured ? (
                      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                        <PayInvoiceButton invoiceId={featured.id} child={child?.studentId ?? null} tone="go" />
                        <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                          Pays {featured.number}
                          {unpaid.length > 1 && (
                            <>
                              {" · "}
                              <Money amount={featured.total} currency={featured.currency} className="font-semibold" />
                            </>
                          )}
                        </p>
                      </div>
                    ) : (
                      <p className="mt-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                        Paid by bank transfer. The invoice below says how.
                      </p>
                    )}
                  </>
                )}
              </div>
            </Panel>
          </section>

          <Section
            id="packages"
            label={child ? `${childName}'s packages` : "Your packages"}
            action={
              child || active.length === 0 ? undefined : (
                <Link href="/student/tutors" {...studentButton("ghost")}>
                  Buy more sessions
                </Link>
              )
            }
          >
            {active.length === 0 ? (
              <EmptyInvite
                title="No active package"
                action={
                  child ? undefined : (
                    <Link href="/student/tutors" {...studentButton("primary")}>
                      Find a tutor
                    </Link>
                  )
                }
              >
                {child
                  ? `When ${childName} has a package, you can see what's left on it and renew it from here.`
                  : "A package is a block of sessions paid up front: cheaper per class, and no arranging payment mid-term. Pick a tutor to see their packages and prices."}
              </EmptyInvite>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                {active.map((row) => {
                  const term = termsById.get(row.id);
                  const request = requestByPackage.get(row.id) ?? null;
                  const quote = term ? renewalQuote(term) : null;

                  /**
                   * Who the package is with, in the card's action slot because
                   * `PackageCard` has no slot under the subject. A link to the
                   * tutor's own page, so "which Maths package is this" is
                   * answered by a name and a profile rather than by the price.
                   */
                  const tutor = row.tutorName ? (
                    <p className="mb-3 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      With{" "}
                      {row.tutorSlug ? (
                        <Link
                          href={`/tutor-profile/${row.tutorSlug}/`}
                          className="font-semibold underline underline-offset-2"
                          style={{ color: "var(--ac-navy-500)" }}
                        >
                          {row.tutorName}
                        </Link>
                      ) : (
                        <span className="font-semibold">{row.tutorName}</span>
                      )}
                    </p>
                  ) : null;

                  /**
                   * No `term` means the second read found no row for a package
                   * the first read returned — only possible if it was deleted
                   * between the two queries. No controls rather than controls
                   * quoting a package that is gone.
                   */
                  const controls = !term ? null : child ? (
                    quote && (
                      <PayForChild
                        packageId={term.id}
                        subject={term.subject}
                        childName={childName ?? "your child"}
                        quote={quote}
                        emphasis={term.sessionsTotal - term.sessionsUsed <= 2}
                      />
                    )
                  ) : (
                    <PackageActions
                      pkg={{
                        id: term.id,
                        subject: term.subject,
                        sessionsTotal: term.sessionsTotal,
                        sessionsUsed: term.sessionsUsed,
                        ratePerSession: term.ratePerSession,
                        currency: term.currency,
                        status: term.status,
                        startsAt: term.startsAt.toISOString(),
                      }}
                      quote={quote}
                      policy={policy}
                      configured={configured}
                      deskReady={terms.refundDeskReady}
                      now={now}
                      request={
                        request
                          ? {
                              requestedLabel: day(request.requestedAt),
                              answered: request.answeredAt !== null,
                              closed: request.closed,
                              refundLabel: request.refund ? (REFUND_WORDS[request.refund.status] ?? null) : null,
                              refundTone: request.refund ? refundTone(request.refund.status) : undefined,
                            }
                          : null
                      }
                    />
                  );

                  return (
                    <PackageCard
                      key={row.id}
                      subject={row.subject}
                      total={row.sessionsTotal}
                      used={row.sessionsUsed}
                      price={row.ratePerSession}
                      currency={row.currency}
                      expires={day(row.expiresAt)}
                      action={
                        tutor || controls ? (
                          <>
                            {tutor}
                            {controls}
                          </>
                        ) : undefined
                      }
                    />
                  );
                })}
              </div>
            )}
          </Section>

          <Section id="invoices" label="Invoices">
            {money.invoices.length === 0 ? (
              <EmptyInvite
                title="No invoices yet."
                action={
                  child ? undefined : (
                    <Link href="/student/tutors" {...studentButton("ghost")}>
                      See packages
                    </Link>
                  )
                }
              >
                You get one for every package and every block of classes, and it stays here for as long as the
                account exists.
              </EmptyInvite>
            ) : (
              /**
               * One table, not a table plus a card list: on a phone each row
               * reflows into a card (a grid), from 1024px it is a table with a
               * header row. One copy of every figure and every button, so
               * nothing is in the page twice with half of it hidden.
               */
              <Panel>
                <table className="block w-full border-collapse text-left lg:table">
                  <thead className="sr-only lg:not-sr-only lg:table-header-group">
                    <tr className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      <th scope="col" className="pb-2.5 pl-5 pr-3 pt-4 font-semibold">
                        Invoice
                      </th>
                      <th scope="col" className="px-3 pb-2.5 pt-4 font-semibold">
                        Date
                      </th>
                      <th scope="col" className="px-3 pb-2.5 pt-4 font-semibold">
                        Status
                      </th>
                      <th scope="col" className="px-3 pb-2.5 pt-4 text-right font-semibold">
                        Amount
                      </th>
                      <th scope="col" className="pb-2.5 pl-3 pr-5 pt-4">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="block lg:table-row-group">
                    {money.invoices.map((row) => {
                      const status = INVOICE_STATUS[row.status] ?? INVOICE_STATUS.issued;
                      const detail = [row.tutorName, row.status === "issued" && row.dueAt ? `Due ${day(row.dueAt)}` : null]
                        .filter(Boolean)
                        .join(" · ");
                      const owesOnline = row.status === "issued" && payableOnline(row);
                      const transferOnly = row.status === "issued" && !owesOnline;
                      // The featured invoice's Pay now is in the Balance card above.
                      const payHere = owesOnline && row.id !== featured?.id;
                      /**
                       * The document is a page, not a stored file, so every
                       * invoice in the student's own list opens and prints. Not in
                       * a parent's view of it: that route is scoped to the account
                       * the invoice is addressed to, and a link that 404s is worse
                       * than none. A parent's own receipt is the payment row below.
                       */
                      const showDocument = !child;

                      return (
                        <tr
                          key={row.id}
                          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 border-t px-4 py-4 first:border-t-0 sm:px-5 lg:table-row lg:p-0 lg:first:border-t"
                          style={{ borderColor: "var(--ac-line)" }}
                        >
                          <td className="col-start-1 row-start-1 min-w-0 lg:table-cell lg:py-4 lg:pl-5 lg:pr-3 lg:align-middle">
                            <Ref value={row.number} />
                            {detail && (
                              <p className="ac-num mt-1 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                                {detail}
                              </p>
                            )}
                          </td>
                          <td
                            className="ac-num col-start-1 row-start-2 self-center whitespace-nowrap text-[length:var(--ac-text-sm)] lg:table-cell lg:px-3 lg:py-4 lg:align-middle"
                            style={{ color: "var(--ac-ink-2)" }}
                          >
                            {day(row.status === "paid" ? row.paidAt : row.issuedAt) ?? day(row.issuedAt)}
                          </td>
                          <td className="col-start-2 row-start-2 justify-self-end lg:table-cell lg:px-3 lg:py-4 lg:align-middle">
                            <StatusChip word={status.word} tone={status.tone} />
                          </td>
                          <td className="col-start-2 row-start-1 whitespace-nowrap text-right lg:table-cell lg:px-3 lg:py-4 lg:align-middle">
                            <Money amount={row.total} currency={row.currency} className="font-semibold" />
                          </td>
                          <td
                            className={`col-span-2 row-start-3 lg:table-cell lg:py-3 lg:pl-3 lg:pr-5 lg:align-middle ${
                              transferOnly || payHere || showDocument ? "" : "hidden"
                            }`}
                          >
                            <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
                              {transferOnly && (
                                <p
                                  className="min-w-0 basis-full text-[length:var(--ac-text-sm)] lg:ml-auto lg:max-w-[30ch] lg:text-right"
                                  style={{ color: "var(--ac-ink-2)" }}
                                >
                                  {/* No page holds our bank details, so the team gives them. */}
                                  Cannot be paid online.{" "}
                                  <Link
                                    href="/student/messages"
                                    style={{ color: "var(--ac-navy-500)" }}
                                    className="font-semibold underline underline-offset-2"
                                  >
                                    Message the IBGram team
                                  </Link>{" "}
                                  for the bank account details, and quote {row.number} on the transfer.
                                </p>
                              )}
                              {payHere && <PayInvoiceButton invoiceId={row.id} child={child?.studentId ?? null} />}
                              {showDocument && (
                                <Link href={`/student/payments/invoices/${row.id}/`} {...studentButton("ghost")}>
                                  Invoice<span className="sr-only"> {row.number}</span>
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Panel>
            )}
          </Section>

          {/**
           * Someone else paying (studentplan.md S5: "parent paying for a
           * student — parent's card, student's package, one receipt").
           *
           * A linked parent renews packages and pays issued invoices from
           * their own login, through `?child=` (`startInvoicePayment`). This
           * says so, and keeps the invoice number for a bank transfer.
           */}
          {!child && unpaid.length > 0 && (
            <Section label="If someone else is paying">
              <Panel className="p-5">
                <p className="min-w-0 max-w-[68ch]" style={{ color: "var(--ac-ink-2)" }}>
                  Where an invoice has a Pay now button above, you can pay it online, or a parent or guardian
                  linked to your account can pay it from their own login, with the receipt going to them. Paying
                  by bank transfer? Ask the team for the account details first. Quote the invoice number so it is
                  matched to your account.
                </p>
                <ul className="mt-3 divide-y divide-[var(--ac-line)]">
                  {unpaid.map((row) => (
                    <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                      <span className="ac-num min-w-0 flex-1" style={{ color: "var(--ac-ink)" }}>
                        {row.number}
                        {row.dueAt && (
                          <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                            {" "}
                            · due {day(row.dueAt)}
                          </span>
                        )}
                      </span>
                      <Money amount={row.total} currency={row.currency} className="shrink-0 font-semibold" />
                    </li>
                  ))}
                </ul>
                <Link href="/student/messages" {...studentButton("ghost", "mt-3")}>
                  Ask the team how to pay
                </Link>
              </Panel>
            </Section>
          )}

          <Section id="history" label="Payment history" count={money.payments.length}>
            {money.payments.length === 0 ? (
              <EmptyInvite title="No payments yet">Payments you make will be listed here.</EmptyInvite>
            ) : (
              <Panel className="px-4 sm:px-5">
                <ul className="divide-y divide-[var(--ac-line)]">{money.payments.slice(0, HISTORY_SHOWN).map(historyRow)}</ul>
                {/* The newest five, then the rest behind a native disclosure: no state, and it opens without script. */}
                {money.payments.length > HISTORY_SHOWN && (
                  <details className="group border-t" style={{ borderColor: "var(--ac-line)" }}>
                    <summary
                      className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-4"
                      style={{ color: "var(--ac-navy-500)" }}
                    >
                      <span className="group-open:hidden">Show all {money.payments.length}</span>
                      <span className="hidden group-open:inline">Show fewer</span>
                    </summary>
                    <ul className="divide-y divide-[var(--ac-line)] border-t" style={{ borderColor: "var(--ac-line)" }}>
                      {money.payments.slice(HISTORY_SHOWN).map(historyRow)}
                    </ul>
                  </details>
                )}
              </Panel>
            )}
          </Section>

          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Something wrong with a charge?{" "}
            <Link href="/student/messages" style={{ color: "var(--ac-navy-500)" }} className="font-semibold underline underline-offset-2">
              Message the IBGram team
            </Link>{" "}
            — refunds are handled in writing, never over the phone, so you always have the record.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Resolve the order the student just paid for, only if it is theirs (as the
 * student or as the payer). Someone else's order id in the URL reads as
 * nothing at all.
 */
async function settleReturn(orderId: string | null, viewerId: string): Promise<"paid" | "pending" | "failed" | null> {
  if (!orderId || !ORDER_ID_RE.test(orderId)) return null;
  const payment = await syncPayment(orderId).catch(() =>
    prisma.payment.findUnique({ where: { orderId } }).catch(() => null),
  );
  if (!payment || (payment.studentId !== viewerId && payment.payerUserId !== viewerId)) return null;
  if (payment.status === "paid") {
    await settleInvoicePayment(orderId).catch(() => null);
    await fulfilPackage(orderId).catch(() => null);
    return "paid";
  }
  return payment.status === "failed" ? "failed" : "pending";
}
