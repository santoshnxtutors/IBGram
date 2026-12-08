import { prisma } from "@/lib/db";
import {
  EMAIL_HOURLY_CAP_KEY,
  EMAIL_KILL_SWITCH_KEY,
  hourlyCapFromSetting,
  PER_RECIPIENT_DAILY,
  PER_RECIPIENT_HOURLY,
} from "@/lib/notifications/types";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../../_lib/access";
import { matrixSummary, type MatrixRule } from "../../_lib/notification-matrix";
import { MetricRail, Panel } from "../../_ui/page-shell";
import { EmailHourlyCapPanel, EmailKillSwitchPanel, NotificationMatrix } from "./NotificationsClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Notifications | IB Gram Admin" };

/**
 * The §5.3 coverage matrix, editable, plus the switch that stops email.
 *
 * The grid is laid out from the event catalogue rather than from the rules that
 * happen to exist, which is the whole difference between a configuration
 * surface and a list of past decisions. An empty database renders the full
 * matrix with every cell reading "not set" — so the page answers "what COULD we
 * notify people about" as well as "what do we".
 *
 * A cell for an audience the event does not have is a dash, never an empty
 * editable cell. The contract's `audiences` list is what decides, and an
 * editable cell for "tell parents a payout failed" would be an invitation to
 * configure a notification that can never be delivered — indistinguishable,
 * afterwards, from one that simply was not set up.
 */

const formatWhen = (at: Date) =>
  new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(at);

/** The cap setting's reason and time, beside the number `hourlyCapFromSetting` reads. */
function readCapNote(value: unknown): { reason: string | null; at: Date | null } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { reason: null, at: null };
  const record = value as Record<string, unknown>;
  const at = typeof record.at === "string" ? new Date(record.at) : null;
  return {
    reason: typeof record.reason === "string" && record.reason ? record.reason : null,
    at: at && !Number.isNaN(at.getTime()) ? at : null,
  };
}

/** The automation page's narrowing, applied to the email switch. */
function readKillSwitch(value: unknown): { on: boolean; reason: string | null; at: Date | null } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { on: false, reason: null, at: null };
  }
  const record = value as Record<string, unknown>;
  const at = typeof record.at === "string" ? new Date(record.at) : null;
  return {
    on: record.on === true,
    reason: typeof record.reason === "string" && record.reason ? record.reason : null,
    at: at && !Number.isNaN(at.getTime()) ? at : null,
  };
}

export default async function NotificationsPage() {
  await requireCapability("settings.manage");

  let rules: MatrixRule[] = [];
  let templateKeys: string[] = [];
  let killSwitch = { on: false, reason: null as string | null, at: null as Date | null };
  let cap = { perHour: hourlyCapFromSetting(null), reason: null as string | null, at: null as Date | null };
  let loadError: string | null = null;

  try {
    const [ruleRows, templateRows, setting, capSetting] = await Promise.all([
      prisma.notificationRule.findMany({
        orderBy: [{ eventType: "asc" }, { audience: "asc" }],
        select: {
          id: true,
          eventType: true,
          audience: true,
          audienceRef: true,
          channels: true,
          templateKey: true,
          throttleMinutes: true,
          dryRun: true,
          enabled: true,
        },
      }),
      prisma.emailTemplate.findMany({ orderBy: { key: "asc" }, select: { key: true } }),
      prisma.siteSetting.findUnique({ where: { key: EMAIL_KILL_SWITCH_KEY }, select: { value: true } }),
      prisma.siteSetting.findUnique({ where: { key: EMAIL_HOURLY_CAP_KEY }, select: { value: true } }),
    ]);

    rules = ruleRows as MatrixRule[];
    templateKeys = templateRows.map((row) => row.key);
    killSwitch = readKillSwitch(setting?.value);
    cap = { perHour: hourlyCapFromSetting(capSetting?.value), ...readCapNote(capSetting?.value) };
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Notification rules are not set up on this environment yet — the Phase 7 migration has not been run. Nothing is broken: every email still comes from the code path that sent it before."
      : error instanceof Error
        ? error.message
        : "Could not load the notification rules.";
  }

  const summary = matrixSummary(rules);
  const narrowed = rules.filter((rule) => rule.audienceRef !== "");

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Notifications"
        description="Every event the platform can notify about, and who hears it on which channel. The grid is drawn from the event catalogue, so a cell that reads 'not set' is a notification nobody is getting — not one that does not exist."
      />

      <MetricRail
        metrics={[
          { label: "Rules configured", value: summary.configured },
          { label: "Live", value: summary.live },
          { label: "In dry run", value: summary.dryRun },
          { label: "Sending email", value: summary.emailing },
          { label: "Undeliverable", value: summary.inapplicable },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Notification rules unavailable" detail={loadError} />
      ) : (
        <>
          <EmailKillSwitchPanel
            on={killSwitch.on}
            reason={killSwitch.reason}
            since={killSwitch.at ? formatWhen(killSwitch.at) : null}
          />

          <EmailHourlyCapPanel
            perHour={cap.perHour}
            reason={cap.reason}
            since={cap.at ? formatWhen(cap.at) : null}
          />

          <Panel className="mb-6">
            <p className="ac-section mb-1">The ceilings that apply on top of every rule</p>
            <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              No address gets more than {PER_RECIPIENT_HOURLY} emails an hour or {PER_RECIPIENT_DAILY} a day, and
              the platform sends at most {cap.perHour.toLocaleString("en-IN")} an hour in total — crossing that
              queues rather than drops. Transactional mail (receipts, password resets, credentials) is exempt from
              the per-address ceilings, because being throttled out of a receipt is a billing dispute. The
              per-address ceilings are constants in the code, so changing one is a commit somebody reviews; the
              platform cap is the one that can be moved, above, inside a fixed range and with a reason.
            </p>
          </Panel>

          {summary.inapplicable > 0 && (
            <Panel className="mb-6">
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                {summary.inapplicable} rule{summary.inapplicable === 1 ? "" : "s"} name an event or an audience
                the catalogue does not have, so nothing can ever deliver them. They are marked in the grid, or —
                if the event itself is unknown — listed under it.
              </p>
            </Panel>
          )}

          <NotificationMatrix rules={rules} templateKeys={templateKeys} />

          {narrowed.length > 0 && (
            <Panel className="mt-6">
              <p className="ac-section mb-2">Rules narrowed to one staff level or one person</p>
              <p className="mb-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                These are not grid cells — a single column cannot stand for &quot;a staff level&quot; or
                &quot;one person&quot;, both of which carry a reference. They are listed so they are not
                invisible; editing them is not built yet.
              </p>
              <ul className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {narrowed.map((rule) => (
                  <li key={rule.id}>
                    <code className="ac-data">{rule.eventType}</code> → {rule.audience} ({rule.audienceRef}):{" "}
                    {rule.channels.join(", ") || "no channels"}
                    {rule.dryRun && " · dry run"}
                    {!rule.enabled && " · off"}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </AdminShell>
  );
}
