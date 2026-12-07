import Link from "next/link";

import { prisma } from "@/lib/db";
import { EMAIL_KILL_SWITCH_KEY } from "@/lib/notifications/types";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import {
  CHANNELS,
  MESSAGE_STATUSES,
  STATUS_MEANING,
  STATUS_SPINE,
  STATUS_TONE,
  emailLogHref,
  isMessageStatus,
  readEmailLogFilters,
  statusesFor,
  type EmailLogFilters,
} from "../_lib/email-centre";
import { maskEmail } from "../_lib/masking";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { Ref, StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel } from "../_ui/page-shell";
import { ResendButton, SuppressionPanel } from "./EmailCentreClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email centre | IB Gram Admin" };

/**
 * Every email this platform sent, and what became of it.
 *
 * The page exists to answer one question — "they say they never got it" — and
 * the answer is almost never "it failed". It is one of eight states, and the
 * two that matter most are the two nothing else in the console can show:
 * `throttled` and `suppressed`. Those mean WE decided not to send, which is a
 * correct outcome of the volume guard and an infuriating one to debug from the
 * outside, because the recipient's inbox and the SES console look identical to
 * a message that was never generated at all.
 *
 * So the default filter is "did not arrive", the status glossary is on the page
 * rather than behind a tooltip, and a suppressed row names the suppression that
 * stopped it.
 *
 * Gated on `logs.view`: reading what was sent is a lower bar than changing
 * delivery. Resend and the suppression list are separately gated on
 * `integrations.manage`, and the panels simply do not render without it.
 */

type MessageRow = {
  id: string;
  channel: string;
  templateKey: string | null;
  toRef: string;
  subject: string | null;
  status: string;
  providerId: string | null;
  error: string | null;
  sentAt: Date | null;
  createdAt: Date;
  openedAt: Date | null;
  clickedAt: Date | null;
};

type SuppressionRow = {
  id: string;
  address: string;
  reason: string;
  detail: string | null;
  releasedAt: Date | null;
  createdAt: Date;
};

/** Newest 200 matching rows. A log is read from the top, not paged to the end. */
const LIMIT = 200;

function since24h(): Date {
  return new Date(Date.now() - 24 * 60 * 60 * 1000);
}

function Chip({ href, label, active, title }: { href: string; label: string; active: boolean; title?: string }) {
  return (
    <Link
      href={href}
      title={title}
      aria-current={active ? "true" : undefined}
      className="rounded-full border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold whitespace-nowrap transition-colors"
      style={{
        borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: active ? "var(--ac-navy-50)" : "var(--ac-surface)",
        color: active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
      }}
    >
      {label}
    </Link>
  );
}

/**
 * Every column carries a width.
 *
 * Mixed widths are worse than none: under `table-layout: fixed` the declared
 * ones bind and the rest collapse to their content, which is how a status pill
 * once rendered one letter per line.
 */
function columnsFor(options: {
  reveal: boolean;
  mayResend: boolean;
  engagementTracked: boolean;
}): Array<LedgerColumn<MessageRow>> {
  const columns: Array<LedgerColumn<MessageRow>> = [
    {
      key: "when",
      header: "When",
      width: "8rem",
      primary: true,
      cell: (row) => <Timestamp value={row.sentAt ?? row.createdAt} />,
    },
    {
      key: "status",
      header: "Status",
      width: "11rem",
      cell: (row) =>
        isMessageStatus(row.status) ? (
          <span title={STATUS_MEANING[row.status]}>
            <StatusDot tone={STATUS_TONE[row.status]} label={row.status} />
          </span>
        ) : (
          // A status this build does not know about is shown as it is stored.
          // Coercing it to "failed" would invent a fact about the send.
          <StatusDot tone="idle" label={row.status || "unknown"} />
        ),
    },
    {
      key: "toRef",
      header: "Recipient",
      width: "15rem",
      cell: (row) => (
        <span className="ac-data" style={{ color: "var(--ac-ink)" }}>
          {options.reveal ? row.toRef : maskEmail(row.toRef)}
        </span>
      ),
    },
    {
      key: "subject",
      header: "Subject",
      width: "20rem",
      cell: (row) => row.subject || <span style={{ color: "var(--ac-ink-3)" }}>—</span>,
    },
    {
      key: "channel",
      header: "Channel",
      width: "6rem",
      cell: (row) => row.channel,
    },
    {
      key: "templateKey",
      header: "Template",
      width: "12rem",
      cell: (row) =>
        row.templateKey ? <Ref value={row.templateKey} /> : <span style={{ color: "var(--ac-ink-3)" }}>—</span>,
    },
    /**
     * Opened / clicked.
     *
     * This column was removed once, for a good reason: nothing wrote
     * `openedAt`, so it was permanently two em-dashes — and a blank
     * engagement column does not read as "not tracked", it reads as "nobody
     * opens our email". That is a number somebody makes a decision on.
     *
     * `/api/webhooks/ses` now records Open and Click, so the column is back
     * with the distinction that was missing: when tracking is off it says so,
     * in words, once per row rather than showing a dash that lies. "Not
     * tracked" and "not opened" are different facts and the screen has to tell
     * them apart.
     */
    {
      key: "engagement",
      header: "Opened / clicked",
      width: "11rem",
      cell: (row) => {
        if (!options.engagementTracked) {
          return (
            <span style={{ color: "var(--ac-ink-3)" }} title="Set SES_ENGAGEMENT_TRACKING=on once SES open/click tracking is configured on the sending identity.">
              not tracked
            </span>
          );
        }
        if (row.clickedAt) {
          return (
            <span style={{ color: "var(--ac-ok)" }}>
              clicked <Timestamp value={row.clickedAt} />
            </span>
          );
        }
        if (row.openedAt) {
          return (
            <span>
              opened <Timestamp value={row.openedAt} />
            </span>
          );
        }
        // Genuinely not opened — only reachable when tracking IS on, so the
        // dash here means what it looks like.
        return <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
      },
    },
    {
      key: "why",
      header: "Why / provider id",
      width: "18rem",
      cell: (row) => {
        if (row.error) return <span style={{ color: "var(--ac-danger)" }}>{row.error}</span>;
        if (isMessageStatus(row.status) && (row.status === "suppressed" || row.status === "throttled")) {
          // The one row on the page that has to explain itself. Without this
          // sentence the reader sees a word they will read as a bug in the
          // sender, and go looking for one.
          return <span style={{ color: "var(--ac-warn)" }}>{STATUS_MEANING[row.status]}</span>;
        }
        return row.providerId ? <Ref value={row.providerId} /> : <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
      },
    },
  ];

  if (options.mayResend) {
    columns.push({
      key: "resend",
      header: "Resend",
      width: "7rem",
      align: "right",
      cell: (row) => <ResendButton id={row.id} channel={row.channel} status={row.status} />,
    });
  }

  return columns;
}

export default async function EmailLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("logs.view");

  const filters: EmailLogFilters = readEmailLogFilters(await searchParams);
  const [mayResend, reveal] = await Promise.all([can("integrations.manage"), canSeeContactDetails()]);

  /**
   * Is SES open/click tracking actually switched on for the sending identity?
   *
   * An environment variable and not an inference from the data: "no row has an
   * `openedAt`" is exactly as true on a correctly-tracked account whose mail
   * nobody opened as it is on an untracked one, and the whole point of this
   * column is to tell those two apart.
   */
  const engagementTracked = (process.env.SES_ENGAGEMENT_TRACKING ?? "").trim().toLowerCase() === "on";

  const statuses = statusesFor(filters);
  const where = {
    ...(statuses ? { status: { in: statuses } } : {}),
    ...(filters.channel === "all" ? {} : { channel: filters.channel }),
    ...(filters.template ? { templateKey: filters.template } : {}),
    // `contains` rather than equals: an operator pastes a whole address, part
    // of one, or a domain when they are looking for everything to one school.
    ...(filters.q ? { toRef: { contains: filters.q, mode: "insensitive" as const } } : {}),
  };

  let rows: MessageRow[] = [];
  let matching = 0;
  let total = 0;
  let byStatus: Array<{ status: string; _count: { _all: number } }> = [];
  let templates: string[] = [];
  let suppressions: SuppressionRow[] = [];
  let activeSuppressions = 0;
  let killSwitchOn = false;
  let loadError: string | null = null;

  try {
    const dayAgo = since24h();
    const [messageRows, matchCount, allCount, statusRows, templateRows, suppressionRows, suppressedCount, setting] =
      await Promise.all([
        prisma.outboundMessage.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: LIMIT,
          select: {
            id: true,
            channel: true,
            templateKey: true,
            toRef: true,
            subject: true,
            status: true,
            providerId: true,
            error: true,
            sentAt: true,
            createdAt: true,
            openedAt: true,
            clickedAt: true,
          },
        }),
        prisma.outboundMessage.count({ where }),
        prisma.outboundMessage.count(),
        /**
         * The rail is windowed to 24 hours and counted separately, never off
         * the 200 rows above. Counting a filtered, truncated page makes the
         * metrics agree with whatever the reader clicked, and "failed: 0"
         * while the filter excluded failures is worse than no metric.
         */
        prisma.outboundMessage.groupBy({
          by: ["status"],
          where: { createdAt: { gte: dayAgo } },
          _count: { _all: true },
          orderBy: { status: "asc" },
        }),
        prisma.outboundMessage.groupBy({
          by: ["templateKey"],
          _count: { _all: true },
          orderBy: { templateKey: "asc" },
        }),
        prisma.emailSuppression.findMany({
          orderBy: [{ releasedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
          take: 100,
          select: { id: true, address: true, reason: true, detail: true, releasedAt: true, createdAt: true },
        }),
        prisma.emailSuppression.count({ where: { releasedAt: null } }),
        prisma.siteSetting.findUnique({ where: { key: EMAIL_KILL_SWITCH_KEY }, select: { value: true } }),
      ]);

    rows = messageRows as MessageRow[];
    matching = matchCount;
    total = allCount;
    byStatus = statusRows;
    templates = templateRows
      .map((entry) => entry.templateKey)
      .filter((key): key is string => Boolean(key));
    suppressions = suppressionRows;
    activeSuppressions = suppressedCount;

    const value = setting?.value;
    killSwitchOn =
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>).on === true
        : false;
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The email centre is not set up on this environment yet — the Phase 7 migration has not been run, so there is no outbound log to read."
      : error instanceof Error
        ? error.message
        : "Could not load the outbound log.";
  }

  const count = (status: string) => byStatus.find((entry) => entry.status === status)?._count._all ?? 0;
  const held = count("suppressed") + count("throttled");

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Email centre"
        description="Every message that left the platform, and the reason the ones that did not. A row saying suppressed or throttled means we decided not to send — that is a correct outcome of the volume guard, and this is the only page it is visible from."
      />

      <MetricRail
        metrics={[
          { label: "Sent, 24h", value: count("sent") },
          {
            label: "Failed, bounced or complained, 24h",
            value: count("failed") + count("bounced") + count("complained"),
          },
          { label: "Held back, 24h", value: held },
          { label: "Rehearsed, 24h", value: count("dry-run") },
          { label: "Addresses suppressed", value: activeSuppressions },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Email centre unavailable" detail={loadError} />
      ) : (
        <>
          {killSwitchOn && (
            <Panel className="mb-4">
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                The email kill switch is ON. Non-transactional email is being recorded as suppressed and sent to
                nobody. Receipts, password resets and credentials still go out. Turn it off in System →
                Notifications.
              </p>
            </Panel>
          )}

          <Panel className="mb-4">
            <p className="ac-section mb-2">What each status means</p>
            <dl className="grid gap-x-6 gap-y-1.5 text-[length:var(--ac-text-xs)] lg:grid-cols-2">
              {MESSAGE_STATUSES.map((status) => (
                <div key={status} className="flex gap-2">
                  <dt className="shrink-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {status}
                  </dt>
                  <dd style={{ color: "var(--ac-ink-2)" }}>{STATUS_MEANING[status]}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Bounces and complaints arrive from SES automatically and suppress the address. Opens and clicks are
              not tracked at all — that needs SES open/click tracking switched on, which has not been done — so this
              page does not show them rather than showing an empty column that reads as nobody opening anything.
            </p>
          </Panel>

          {/* A plain GET form, so a filtered view is a URL somebody can paste
              into a ticket and it works with JavaScript off. */}
          <form
            method="get"
            action="/admin/email-log"
            className="mb-4 grid gap-2 rounded-[var(--ac-radius)] border p-3 md:grid-cols-[1fr_14rem_auto]"
            style={{ background: "var(--ac-surface-2)", borderColor: "var(--ac-line)" }}
          >
            {filters.status !== "stuck" && <input type="hidden" name="status" value={filters.status} />}
            {filters.channel !== "all" && <input type="hidden" name="channel" value={filters.channel} />}
            <label>
              <span className="ac-section">Recipient</span>
              <input
                name="q"
                type="search"
                defaultValue={filters.q}
                placeholder="part of an address, or a whole domain"
                className="mt-1 h-9 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
              />
            </label>
            <label>
              <span className="ac-section">Template</span>
              <select
                name="template"
                defaultValue={filters.template}
                className="mt-1 h-9 w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
              >
                <option value="">Any template</option>
                {templates.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end gap-2">
              <button
                type="submit"
                className="h-9 rounded-[var(--ac-radius-sm)] px-4 text-[length:var(--ac-text-sm)] font-semibold"
                style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)", border: "none" }}
              >
                Search
              </button>
              {(filters.q || filters.template) && (
                <Link
                  href={emailLogHref(filters, { q: "", template: "" })}
                  className="h-9 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold leading-9"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
                >
                  Clear
                </Link>
              )}
            </div>
          </form>

          <Ledger
            caption="Outbound messages, newest first — when, what became of it, who it was addressed to, the subject, the channel, the template, and the reason or provider id"
            columns={columnsFor({ reveal, mayResend, engagementTracked })}
            rows={rows}
            getRowKey={(row) => row.id}
            getRowState={(row) => (isMessageStatus(row.status) ? STATUS_SPINE[row.status] : "idle")}
            toolbar={
              <>
                <span className="ac-section">Outcome</span>
                <Chip
                  href={emailLogHref(filters, { status: "stuck" })}
                  label="Did not arrive"
                  active={filters.status === "stuck"}
                  title="Everything except sent and rehearsed: the rows that explain a complaint."
                />
                {MESSAGE_STATUSES.map((status) => (
                  <Chip
                    key={status}
                    href={emailLogHref(filters, { status })}
                    label={status}
                    active={filters.status === status}
                    title={STATUS_MEANING[status]}
                  />
                ))}
                <Chip href={emailLogHref(filters, { status: "all" })} label="All" active={filters.status === "all"} />

                <span className="ac-section ml-2">Channel</span>
                <Chip
                  href={emailLogHref(filters, { channel: "all" })}
                  label="Either"
                  active={filters.channel === "all"}
                />
                {CHANNELS.map((channel) => (
                  <Chip
                    key={channel}
                    href={emailLogHref(filters, { channel })}
                    label={channel}
                    active={filters.channel === channel}
                  />
                ))}
              </>
            }
            banner={
              <p
                className="px-3 py-2 text-[length:var(--ac-text-xs)]"
                style={{ color: "var(--ac-ink-3)", borderBottom: "1px solid var(--ac-line)" }}
              >
                {rows.length === LIMIT
                  ? `Newest ${LIMIT} of ${matching} matching, out of ${total} recorded.`
                  : `${matching} message${matching === 1 ? "" : "s"} match, out of ${total} recorded.`}
                {filters.status === "stuck" && " Sent and rehearsed rows are excluded by default."}
                {!reveal && " Addresses are masked — your level does not include contact details."}
              </p>
            }
            empty={{
              title: total === 0 ? "Nothing has been sent yet" : "No messages match this filter",
              detail:
                total === 0
                  ? "A row is written before each send attempt, so an empty log means nothing has tried to send on this environment."
                  : "Try the All chip, or clear the recipient search. Sent messages are hidden unless you ask for them.",
            }}
          />

          {mayResend && <SuppressionPanel rows={suppressions} />}
        </>
      )}
    </AdminShell>
  );
}
