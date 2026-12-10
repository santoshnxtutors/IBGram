import { prisma } from "@/lib/db";
import {
  PLAN_DEFINITIONS,
  PRICE,
  isBillingInterval,
  isPlan,
  type PlanSource,
} from "@/lib/tutor/subscription";

import { AdminShell } from "../_components/AdminShell";
import { adminFilterHref } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { offsetFor, parseMultiSort, parsePage, toPrismaOrderBy } from "../_ui/ledger-state";
import { Money, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { MetricRail, PageTitle, Panel, Section } from "../_ui/page-shell";
import { GrantPanel, PlanActions, type TutorOption } from "./SubscriptionsDesk";

export const dynamic = "force-dynamic";
export const metadata = { title: "Teacher Pro | IB Gram Admin" };

const BASE_PATH = "/admin/subscriptions";

/**
 * Teacher Pro, from the operations side.
 *
 * Gated on `tutors.plan` — one of the 36 capabilities, held by owner alone
 * until somebody is granted it, which is the right default for a door that
 * hands out licensed content for free. The gate is the first statement of the
 * default export, because `AdminShell` is a CHILD of the returned JSX and every
 * query would otherwise have already run by the time it redirected.
 *
 * ## Why "why" is a column
 *
 * "Pro" tells an operator nothing they can act on. "Earned by teaching in
 * October" and "Granted by priya: onboarding promise, 3 months" are the same
 * plan and completely different situations — one renews itself, one is a
 * promise somebody made that will be questioned when it lapses. Without the
 * sentence, a comped plan is indistinguishable from a bug in the billing code,
 * which is exactly why `grantNote` is NOT NULL-able in practice: every grant
 * this desk writes carries one.
 */

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the security boundary. Every one is a real scalar column on
 * TutorSubscription.
 */
const SORTABLE_KEYS = ["plan", "status", "source", "currentPeriodEnd", "updatedAt"] as const;

/** The filter vocabularies, validated against before anything reaches a `where`. */
const STATUSES = ["active", "past_due", "cancelled", "expired"] as const;
const SOURCES: readonly PlanSource[] = ["paid", "earned", "granted"] as const;

type Row = {
  tutorId: string;
  plan: string;
  status: string;
  source: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  cancelReason: string | null;
  /** Finance (`money.rates`): both absent for a viewer without it. */
  priceAmount?: { toString(): string } | null;
  currency?: string;
  interval: string;
  earnedForMonth: string | null;
  grantedById: string | null;
  grantNote: string | null;
  externalRef: string | null;
  updatedAt: Date;
  tutor: { displayName: string };
};

const STATUS_TONE: Record<string, DotTone> = {
  active: "ok",
  past_due: "warn",
  cancelled: "warn",
  expired: "idle",
};

/** `Object.hasOwn`, never a bare lookup: these values come off a database row,
 *  and `STATUS_TONE["__proto__"]` is truthy. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

function planLabel(value: string): string {
  // An unrecognised plan string is shown as itself rather than guessed at.
  // `entitlementOf` already treats it as free; printing "Free" here too would
  // hide the bad row from the only person who could fix it.
  return isPlan(value) ? PLAN_DEFINITIONS[value].label : `Unknown: ${value}`;
}

/** "2026-10" → "October 2026". Returns the key unchanged if it is malformed. */
function monthLabel(key: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return key;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return key;
  return new Date(Date.UTC(Number(match[1]), month - 1, 1)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The one sentence that says how this tutor came to have what they have.
 *
 * Reads only what is on the row. The brief's example — "earned, taught 11
 * classes in October" — is not reachable: the row stores the MONTH that earned
 * the free month (`earnedForMonth`), not the class count, and inventing a
 * number for the sentence would put a figure on screen that no query backs. So
 * it says the month, which is true.
 */
function whyLine(row: Row, staffName: (id: string | null) => string): string {
  const prefix =
    row.plan === "free"
      ? row.cancelReason
        ? `Revoked: ${row.cancelReason}`
        : "No longer on Pro"
      : row.source === "granted"
        ? `Granted by ${staffName(row.grantedById)}${row.grantNote ? `: ${row.grantNote}` : " — no reason recorded"}`
        : row.source === "earned"
          ? `Earned by teaching in ${row.earnedForMonth ? monthLabel(row.earnedForMonth) : "an unrecorded month"}`
          : `Paid — ${isBillingInterval(row.interval) ? PRICE[row.interval].label : row.interval}` +
            (row.grantNote ? `, extended by hand: ${row.grantNote}` : "");

  const notes: string[] = [];
  if (row.plan !== "free" && row.status === "past_due") {
    // Deliberately not a downgrade — see the contract. Worth saying out loud,
    // because the obvious reading of "past due" is "they have lost access".
    notes.push("renewal failed, access stands until the period ends");
  }
  if (row.plan !== "free" && (row.cancelAtPeriodEnd || row.status === "cancelled")) {
    notes.push("cancelled, running out the time already paid for");
  }
  if (row.plan === "free" && row.externalRef) {
    notes.push("still has a gateway subscription — check it was cancelled");
  }

  return notes.length > 0 ? `${prefix} (${notes.join("; ")})` : prefix;
}

export default async function AdminSubscriptionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("tutors.plan");
  // What a tutor pays for their plan is a price: finance, not plan admin.
  const showPrices = viewer.capabilities.has("money.rates");
  const query = await searchParams;

  const plan = typeof query.plan === "string" && isPlan(query.plan) ? query.plan : null;
  const status =
    typeof query.status === "string" && (STATUSES as readonly string[]).includes(query.status)
      ? query.status
      : null;
  const source =
    typeof query.source === "string" && (SOURCES as readonly string[]).includes(query.source)
      ? query.source
      : null;

  const where = {
    ...(plan ? { plan } : {}),
    ...(status ? { status } : {}),
    ...(source ? { source } : {}),
  };

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ updatedAt: "desc" as const }];
  const now = new Date();

  let rows: Row[] = [];
  let total = 0;
  let grouped: Array<{ source: string; count: number }> = [];
  let proRightNow = 0;
  let tutors: TutorOption[] = [];
  let loadError: string | null = null;

  try {
    const [found, matching, bySource, live, pickList] = await Promise.all([
      prisma.tutorSubscription.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        select: {
          tutorId: true,
          plan: true,
          status: true,
          source: true,
          currentPeriodEnd: true,
          cancelAtPeriodEnd: true,
          cancelReason: true,
          priceAmount: showPrices,
          currency: showPrices,
          interval: true,
          earnedForMonth: true,
          grantedById: true,
          grantNote: true,
          externalRef: true,
          updatedAt: true,
          tutor: { select: { displayName: true } },
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match.
      prisma.tutorSubscription.count({ where }),
      // Counts for the rail are across ALL rows, not the page on screen.
      prisma.tutorSubscription.groupBy({ by: ["source"], _count: { _all: true } }),
      /**
       * How many tutors actually have Pro at this instant.
       *
       * The same three conditions `entitlementOf` applies, as a query: a plan
       * of "pro", a status that is not the sweep's considered "expired", and a
       * period that has not passed. A plain `plan: "pro"` count would include
       * every lapsed row whose nightly sweep has not run yet, and overstate
       * the number operations is judged on.
       */
      prisma.tutorSubscription.count({
        where: {
          plan: "pro",
          status: { not: "expired" },
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
        },
      }),
      // Every tutor, not just the page — the grant panel has to be able to
      // reach a tutor who has no subscription row at all, which is most of
      // them. Capped, like the pairing dropdowns on /admin/accounts.
      prisma.tutor.findMany({
        where: { deletedAt: null },
        orderBy: { displayName: "asc" },
        take: 1000,
        select: { id: true, displayName: true },
      }),
    ]);

    rows = found;
    total = matching;
    grouped = bySource.map((entry) => ({ source: entry.source, count: entry._count._all }));
    proRightNow = live;
    tutors = pickList.map((tutor) => ({ id: tutor.id, name: tutor.displayName }));
  } catch (error) {
    // isMissingTableError matches by CODE (P2021/42P01) and means only "not
    // migrated here" — every other failure keeps its own message.
    loadError = isMissingTableError(error)
      ? "The subscription table is not on this environment yet. Run the teacher/005 migration, and this desk fills itself in."
      : error instanceof Error
        ? error.message
        : "Could not load subscriptions.";
  }

  /**
   * Who granted each plan, resolved once for the page.
   *
   * `grantedById` holds a StaffMember id and carries no foreign key, so a
   * grant survives the person leaving — which also means an id can resolve to
   * nothing, and does for the cutover owner whose id is `env:<username>`.
   * Either way the column shows a name rather than a cuid nobody can read.
   */
  const staffIds = Array.from(
    new Set(
      rows
        .map((row) => row.grantedById)
        .filter((id): id is string => typeof id === "string" && !id.startsWith("env:")),
    ),
  );
  let staff: Array<{ id: string; user: { username: string; firstName: string | null; lastName: string | null } }> = [];
  if (staffIds.length > 0) {
    try {
      staff = await prisma.staffMember.findMany({
        where: { id: { in: staffIds } },
        select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
      });
    } catch {
      // A name is a nicety. Failing to look one up must not take the desk down.
      staff = [];
    }
  }
  const staffName = (id: string | null): string => {
    if (!id) return "somebody no longer recorded";
    if (id.startsWith("env:")) return id.slice("env:".length);
    const match = staff.find((member) => member.id === id);
    if (!match) return "a staff member who has since left";
    const name = [match.user.firstName, match.user.lastName].filter(Boolean).join(" ").trim();
    return name || match.user.username;
  };

  const columns: Array<LedgerColumn<Row>> = [
    { key: "tutor", header: "Tutor", primary: true, cell: (row) => row.tutor.displayName },
    {
      key: "plan",
      header: "Plan",
      width: "9rem",
      sortable: true,
      cell: (row) => (
        <StatusDot tone={row.plan === "pro" ? "ok" : "idle"} label={planLabel(row.plan)} />
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "9rem",
      sortable: true,
      cell: (row) => <StatusDot tone={statusTone(row.status)} label={row.status.replace("_", " ")} />,
    },
    {
      key: "why",
      header: "Why they have it",
      width: "24rem",
      cell: (row) => <span style={{ color: "var(--ac-ink-2)" }}>{whyLine(row, staffName)}</span>,
    },
    {
      key: "currentPeriodEnd",
      header: "Ends",
      width: "9rem",
      sortable: true,
      cell: (row) =>
        row.currentPeriodEnd ? (
          <Timestamp value={row.currentPeriodEnd} />
        ) : (
          <span style={{ color: "var(--ac-ink-3)" }}>No end date</span>
        ),
    },
    ...(showPrices
      ? [
          {
            key: "priceAmount",
            header: "Charged",
            width: "8rem",
            align: "right",
            hideOnMobile: true,
            cell: (row) => (
              <Money amount={row.priceAmount ? row.priceAmount.toString() : null} currency={row.currency ?? "INR"} />
            ),
          } satisfies LedgerColumn<Row>,
        ]
      : []),
    {
      key: "act",
      header: "Change it",
      width: "17rem",
      cell: (row) => (
        <PlanActions
          tutorId={row.tutorId}
          tutorName={row.tutor.displayName}
          live={
            row.plan === "pro" &&
            row.status !== "expired" &&
            (row.currentPeriodEnd === null || row.currentPeriodEnd.getTime() > now.getTime())
          }
          paidTerm={row.source === "paid" && row.plan === "pro" && row.status !== "expired"}
        />
      ),
    },
  ];

  const bySourceCount = (value: string) => grouped.find((entry) => entry.source === value)?.count ?? 0;
  const allRows = grouped.reduce((sum, entry) => sum + entry.count, 0);
  // Changing a filter drops ?page/?sort — staying on page 7 of a different
  // result set is a bug.
  const current = { plan: plan ?? undefined, status: status ?? undefined, source: source ?? undefined };

  return (
    <AdminShell>
      <PageTitle
        title="Teacher Pro"
        description="Who has Teacher Pro, how they got it, and the two ways to change it. Everything a tutor uses to earn — attendance, lesson notes, parent reports, earnings, messages and the Studio — is free forever and is not listed here, because none of it can be granted or taken away."
      />

      <MetricRail
        metrics={[
          { label: "Subscription rows", value: allRows, href: BASE_PATH, active: !plan && !status && !source },
          { label: "Pro right now", value: proRightNow },
          {
            label: "Paying",
            value: bySourceCount("paid"),
            href: adminFilterHref(BASE_PATH, current, "source", "paid"),
            active: source === "paid",
          },
          {
            label: "Earned by teaching",
            value: bySourceCount("earned"),
            href: adminFilterHref(BASE_PATH, current, "source", "earned"),
            active: source === "earned",
          },
          {
            label: "Granted",
            value: bySourceCount("granted"),
            href: adminFilterHref(BASE_PATH, current, "source", "granted"),
            active: source === "granted",
          },
          { label: "Matching filter", value: total },
        ]}
      />

      {/* Hidden while the load failed: a grant the write is certain to refuse
          is a worse answer than the Ledger's error, which says why. */}
      {loadError === null && (
        <Section
          label="Grant Teacher Pro"
          className="mt-1"
        >
          <Panel>
            <GrantPanel tutors={tutors} />
            <p className="mt-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              A grant needs a written reason and is recorded against your name. It charges nobody and refunds nobody;
              it gives the tutor past papers and markschemes, breakout rooms, the IA/EE workspace, and unlimited lesson
              plans and resources.
            </p>
          </Panel>
        </Section>
      )}

      <Section label="Every subscription">
        {/* Plain anchors, so a filter survives a middle-click into a new tab and
            works with no JavaScript at all — the chips are a rendering of the
            URL and nothing more. `adminFilterHref` makes clicking the active one
            clear it, and drops ?page so nobody lands on page 7 of a different
            result set. */}
        <div className="mb-2 flex flex-wrap gap-2" style={{ fontSize: "var(--ac-text-xs)" }}>
          {[
            ...(["pro", "free"] as const).map((value) => ({
              param: "plan",
              value,
              label: PLAN_DEFINITIONS[value].label,
              active: plan === value,
            })),
            ...STATUSES.map((value) => ({
              param: "status",
              value,
              label: value.replace("_", " "),
              active: status === value,
            })),
          ].map((chip) => (
            <a
              key={`${chip.param}-${chip.value}`}
              href={adminFilterHref(BASE_PATH, current, chip.param, chip.value)}
              aria-current={chip.active ? "true" : undefined}
              className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold"
              style={{
                borderColor: chip.active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                color: chip.active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
                background: chip.active ? "var(--ac-navy-50)" : "var(--ac-surface)",
              }}
            >
              {chip.label}
            </a>
          ))}
        </div>

        <Ledger
          caption="Tutors with a subscription row, most recently changed first"
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.tutorId}
          getRowLabel={(row) => row.tutor.displayName}
          // A failed renewal is the row somebody has to do something about.
          getRowState={(row) => (row.status === "past_due" ? "attention" : "idle")}
          multiSort={sort}
          basePath={BASE_PATH}
          query={query}
          total={total}
          pageState={page}
          error={loadError}
          empty={{
            title: plan || status || source ? "No subscriptions match this filter" : "No tutor has a subscription yet",
            detail:
              plan || status || source
                ? "Clear the filters above to see every row."
                : "A row appears here the first time a tutor subscribes, earns a free month by teaching, or is granted Pro above.",
          }}
        />
      </Section>
    </AdminShell>
  );
}
