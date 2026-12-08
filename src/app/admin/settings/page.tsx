import Link from "next/link";

import { readSettings } from "@/lib/settings/store";
import { SETTINGS_DEFAULTS, SETTINGS_KEYS, type SettingsGroup } from "@/lib/settings/types";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { MetricRail, Panel } from "../_ui/page-shell";
import { SHOWN_GROUPS } from "./groups";
import { SettingsForms, type Draft, type GroupSnapshot } from "./SettingsClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings | IB Gram Admin" };

/**
 * The settings the business may change without a deploy.
 *
 * ## Gated, at last
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * ## What changed underneath it
 *
 * The form here used to be a mock: seven inputs with hardcoded `defaultValue`s
 * and a "Save preview" button that did nothing. It is now six real groups
 * backed by `SiteSetting` rows, each one saved with a written reason onto an
 * audit row in the same transaction as the write.
 *
 * The one that earns the phase is the cancellation policy. `DEFAULT_POLICY` is
 * a constant in `@/lib/sessions/cancellation`, and every caller of
 * `quoteCancellation` passed it — so moving the late fee from 50% to 40% was a
 * commit, a review and a deploy. `quoteCancellation` is untouched: it still
 * takes a `policy` argument and still falls back to `DEFAULT_POLICY` when given
 * none. Only the argument the callers hand it has changed.
 *
 * ## What is deliberately not here
 *
 * Commission rates and per-stage SLA minutes already have consoles of their own
 * — with scope ladders, effective dates and dry-run previews that a flat
 * settings field could not express. A second "default commission" box here
 * would be a second source of truth for what a tutor is paid, and the two would
 * eventually disagree. They are linked to instead.
 */
export default async function SettingsPage() {
  await requireCapability("settings.manage");

  const snapshot = await readSettings();
  const readOnly = snapshot.schemaGap !== null;

  const groups = Object.fromEntries(
    (Object.keys(SETTINGS_KEYS) as SettingsGroup[]).map((group) => [
      group,
      {
        value: snapshot[group].value as unknown as Draft,
        defaults: SETTINGS_DEFAULTS[group] as unknown as Draft,
        version: snapshot[group].version,
        unreadable: snapshot[group].unreadable,
      } satisfies GroupSnapshot,
    ]),
  );

  // Of the groups this page shows: a stored-but-hidden group (seo, see
  // ./groups) is not something anybody here can configure.
  const configured = SHOWN_GROUPS.filter((group) => snapshot[group].configured).length;
  const policy = snapshot.cancellation.value;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Settings"
        title="Settings"
        description="The values the business may change without a deploy. Every save carries a written reason onto an audit row, and a group nobody has configured uses the same built-in default the code used before this page existed."
      />

      <MetricRail
        metrics={[
          { label: "Groups configured", value: `${configured} of ${SHOWN_GROUPS.length}` },
          { label: "Free cancellation", value: `${policy.freeHours}h` },
          { label: "Late fee", value: `${policy.lateFeePercent}%` },
          { label: "No-show fee", value: `${policy.noShowFeePercent}%` },
          { label: "Maintenance", value: snapshot.maintenance.value.on ? "ON" : "Off" },
        ]}
      />

      {snapshot.schemaGap && (
        <Panel className="mb-6">
          <p style={{ color: "var(--ac-danger)", fontWeight: 700 }}>Settings cannot be saved here yet</p>
          <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            {snapshot.schemaGap} The forms below are shown read-only so you can see what every value currently
            is.
          </p>
        </Panel>
      )}

      <SettingsForms groups={groups} readOnly={readOnly} />

      <Panel className="mb-6">
        <p className="ac-section mb-1">Settings that live somewhere else, on purpose</p>
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Four things you might expect on this page are edited elsewhere, because each already has a surface
          that says more than a single field could — and a second place to set the same number is how two
          places come to disagree about what a tutor is paid.
        </p>
        <ul className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          <li className="mt-1">
            <Link href="/admin/system/commission" style={{ color: "var(--ac-azure-500)", fontWeight: 600 }}>
              Commission rates
            </Link>{" "}
            — a scope ladder (global, city, subject, tutor) with effective dates and a dry-run preview. Setting
            a <em>global</em> rule there is how you change the house default without a deploy.
          </li>
          <li className="mt-1">
            <Link href="/admin/system/routing" style={{ color: "var(--ac-azure-500)", fontWeight: 600 }}>
              SLA minutes and escalation
            </Link>{" "}
            — one policy per lead stage, each with its own escalation target. The hours those minutes are
            counted in are the part that was hardcoded, and that is the Business hours group above.
          </li>
          <li className="mt-1">
            <Link href="/admin/system/notifications" style={{ color: "var(--ac-azure-500)", fontWeight: 600 }}>
              The email kill switch
            </Link>{" "}
            — already a settings row, written exactly the way these are, and belongs next to the rules it
            halts.
          </li>
          <li className="mt-1">
            SEO titles, descriptions and robots — each page declares its own, in its page record or its
            code. There is deliberately no site-wide default here: one wrong value under every page&apos;s
            metadata (robots: noindex) would quietly take thousands of pages out of search.
          </li>
        </ul>
      </Panel>

      <Panel>
        <p className="ac-section mb-1">Feature flags</p>
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Not built. A flag registry with no code reading any flag is a surface that looks like it does
          something — somebody toggles one, nothing changes, and the time to find out is during an incident.
          The two switches that DO have readers are here already: maintenance mode above, and the email kill
          switch on the notifications page. The next flag with a real reader can join them.
        </p>
      </Panel>
    </AdminShell>
  );
}
