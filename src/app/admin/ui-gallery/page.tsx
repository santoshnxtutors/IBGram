import type { Metadata } from "next";

import { AdminShell } from "../_components/AdminShell";
import {
  AdminButtonLink,
  AdminCard,
  AdminDataTable,
  AdminEmptyState,
  AdminFilterBar,
  AdminLoadingState,
  AdminPill,
  AdminQualityChecklist,
  AdminSecondaryButton,
  AdminSeoScoreCard,
  AdminStatusBadge,
  AdminToast,
} from "../_components/AdminPrimitives";
import { MetricRail, Panel, Section, WorkColumn } from "../_ui/page-shell";
import { BandStrip, Delta, Money, PersonChip, Ref, Sparkline, StatusDot, Timestamp, TrackMeter } from "../_ui/marks";
import { AuditTrail } from "../_ui/AuditTrail";
import { NotificationTray } from "../_ui/NotificationTray";
import { FormsGallery } from "./FormsGallery";

export const metadata: Metadata = {
  title: "UI gallery | IB Gram Admin",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const TOKEN_SWATCHES: Array<{ token: string; note: string }> = [
  { token: "--ac-navy-700", note: "Headings, rail text" },
  { token: "--ac-navy-500", note: "Primary action, links" },
  { token: "--ac-azure-500", note: "Focus, selection, in progress" },
  { token: "--ac-orange-500", note: "Attention — fill only, never text" },
  { token: "--ac-green-600", note: "Verified, paid, healthy" },
  { token: "--ac-danger", note: "A human must act" },
  { token: "--ac-warn", note: "The text-safe orange" },
  { token: "--ac-ink", note: "Primary text · 16.5:1" },
  { token: "--ac-ink-2", note: "Secondary text · 8.1:1" },
  { token: "--ac-ink-3", note: "Tertiary text · 5.4:1" },
  { token: "--ac-line", note: "Hairline — the elevation device" },
  { token: "--ac-surface-2", note: "Table header, rail, wells" },
];

/**
 * Every component in the console on one page, so a change can be eyeballed in
 * one place instead of hunted across 58 screens. Never linked from the rail and
 * never in the sitemap.
 */
export default function AdminUiGalleryPage() {
  return (
    <AdminShell>
      <div className="mb-6 border-b border-[var(--ac-line)] pb-4">
        <h1 className="ac-title">UI gallery</h1>
        <p className="mt-1 text-[length:var(--ac-text-base)] text-[var(--ac-ink-2)]">
          The IBGram Console design system. Switch density in the top bar to check every row height.
        </p>
      </div>

      <Section label="Colour">
        <Panel padded={false}>
          <ul className="divide-y divide-[var(--ac-line)]">
            {TOKEN_SWATCHES.map((swatch) => (
              <li key={swatch.token} className="flex items-center gap-3 px-4 py-2">
                <span
                  aria-hidden
                  className="size-6 shrink-0 rounded-[4px] border border-[var(--ac-line)]"
                  style={{ background: `var(${swatch.token})` }}
                />
                <code className="ac-data w-44 shrink-0">{swatch.token}</code>
                <span className="text-[length:var(--ac-text-sm)] text-[var(--ac-ink-2)]">{swatch.note}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </Section>

      <Section label="Type">
        <Panel>
          <p className="ac-title">Title · Plus Jakarta Sans 600 / 20px</p>
          <p className="ac-section mt-3">Section · Inter 600 / 11px / uppercase</p>
          <p className="mt-2 text-[length:var(--ac-text-sm)]">
            Body · Inter 450 / 13px. Three levels of hierarchy, not seven. Numbers are tabular so a
            column lines up: <span className="ac-num">1,284,900</span> · <span className="ac-num">7.25</span> ·{" "}
            <span className="ac-num">0.08</span>
          </p>
          <p className="mt-2">
            <Ref value="order_PkL29aZqT4" /> <span className="ml-2 ac-data">IBM Plex Mono · ids and refs</span>
          </p>
        </Panel>
      </Section>

      <Section label="Metric rail — replaces the stat-tile grid">
        <MetricRail
          metrics={[
            { label: "Open leads", value: 47, delta: 6, trend: [3, 5, 2, 8, 6, 9, 11] },
            { label: "Demos today", value: 12, trend: [1, 2, 1, 3, 2, 1, 2] },
            { label: "Unpaid", value: "₹1,24,500", delta: -3, invertDelta: true },
            { label: "Needs you", value: 8 },
            { label: "Tutors live", value: 59, delta: 4 },
          ]}
        />
      </Section>

      <Section label="Work column — replaces the card grid">
        <WorkColumn
          items={[
            {
              id: "1",
              state: "attention",
              lead: "09:40",
              title: "Arjun Rao's demo starts in 20m, tutor not confirmed",
              detail: "IB Maths HL · Gurgaon",
              actionLabel: "Confirm",
              actionHref: "/admin/demo-bookings",
            },
            {
              id: "2",
              state: "danger",
              lead: "Overdue 2h",
              title: "Lead #4471 unanswered",
              detail: "Contact form · no reply",
              actionLabel: "Take",
              actionHref: "/admin/leads",
            },
            {
              id: "3",
              state: "active",
              title: "3 tutor documents waiting since Tuesday",
              actionLabel: "Open",
              actionHref: "/admin/tutor-signups",
            },
            { id: "4", state: "done", title: "Payout batch settled", detail: "14 tutors · ₹41,800" },
          ]}
        />
      </Section>

      <Section label="Work column — empty state">
        <WorkColumn items={[]} emptyDetail="Your next class is tomorrow at 4:30." />
      </Section>

      <Section label="Marks">
        <Panel>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="ac-section mb-2">Band strip — IB 1–7 only</p>
              <div className="space-y-1.5">
                <BandStrip band={6} label="Quality" />
                <BandStrip band={4} label="Attainment" />
                <BandStrip band={2} label="Response" />
              </div>
            </div>
            <div>
              <p className="ac-section mb-2">Track meter — every other rate</p>
              <div className="space-y-3">
                <div>
                  <span className="ac-num text-[length:var(--ac-text-sm)]">96%</span>
                  <TrackMeter value={96} tone="ok" className="mt-1" />
                </div>
                <div>
                  <span className="ac-num text-[length:var(--ac-text-sm)]">63%</span>
                  <TrackMeter value={63} tone="warn" className="mt-1" />
                </div>
                <div>
                  <span className="ac-num text-[length:var(--ac-text-sm)]">21%</span>
                  <TrackMeter value={21} tone="danger" className="mt-1" />
                </div>
              </div>
            </div>
            <div>
              <p className="ac-section mb-2">Status — never colour alone</p>
              <div className="flex flex-wrap gap-3 text-[length:var(--ac-text-sm)]">
                <StatusDot tone="ok" label="Verified" />
                <StatusDot tone="warn" label="Pending" />
                <StatusDot tone="danger" label="Overdue" />
                <StatusDot tone="info" label="In review" />
                <StatusDot tone="idle" label="Draft" />
              </div>
            </div>
            <div>
              <p className="ac-section mb-2">Data</p>
              <div className="space-y-1.5 text-[length:var(--ac-text-sm)]">
                <div>
                  <Money amount={48200} /> <Delta value={12} />
                </div>
                <div>
                  <Money amount={null} /> <span className="text-[var(--ac-ink-3)]">— missing value</span>
                </div>
                <div>
                  <Timestamp value="2026-11-07T10:00:00Z" />
                </div>
                <div>
                  <PersonChip name="Priya Menon" detail="IB Maths HL · Gurgaon" />
                </div>
                <Sparkline points={[3, 7, 4, 9, 6, 11, 8, 12]} />
              </div>
            </div>
          </div>
        </Panel>
      </Section>

      <Section label="Table">
        <AdminFilterBar
          filters={[
            { label: "All", href: "#", active: true, count: 412 },
            { label: "Unverified", href: "#", count: 12 },
            { label: "Gurgaon", href: "#", count: 88 },
          ]}
        />
        <AdminDataTable
          columns={["Name", "Quality", "City", "Last seen", "State"]}
          rows={[
            [<PersonChip key="a" name="Priya Menon" />, <BandStrip key="b" band={5} />, "Gurgaon", <Timestamp key="c" value="2026-11-07T10:00:00Z" />, <AdminStatusBadge key="d" status="published" />],
            [<PersonChip key="e" name="Arjun Rao" />, <BandStrip key="f" band={3} />, "Mumbai", <Timestamp key="g" value="2026-11-01T09:00:00Z" />, <AdminStatusBadge key="h" status="review" />],
            [<PersonChip key="i" name="Neha Shah" />, <BandStrip key="j" band={6} />, "Dubai", <Timestamp key="k" value="2026-11-07T11:49:00Z" />, <AdminStatusBadge key="l" status="published" />],
          ]}
        />
      </Section>

      <Section label="Controls and feedback">
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel>
            <div className="flex flex-wrap items-center gap-2">
              <AdminButtonLink href="#">Primary action</AdminButtonLink>
              <AdminSecondaryButton>Secondary</AdminSecondaryButton>
              <AdminPill>Pill</AdminPill>
            </div>
            <div className="mt-4 space-y-2">
              <AdminToast>Saved. 47 rows updated.</AdminToast>
              <AdminLoadingState />
            </div>
          </Panel>
          <Panel>
            <AdminQualityChecklist
              errors={["Meta description is missing"]}
              warnings={["Only one internal link points here"]}
            />
          </Panel>
          <AdminCard>
            <AdminSeoScoreCard score={82} warnings={["Title is 4 characters over the limit"]} />
          </AdminCard>
          <AdminEmptyState title="No tutors match these filters" detail="Clear the city filter to widen the search." />
        </div>
      </Section>

      <Section label="Forms">
        <FormsGallery />
      </Section>

      <Section label="Change history and notifications">
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel>
            <AuditTrail
              truncated
              entries={[
                {
                  id: "sample-1",
                  action: "tutor.status",
                  actor: "priya.ops",
                  at: "2026-11-07T10:00:00.000Z",
                  atLabel: "7 Nov 2026, 3:30 pm IST",
                  reason: "Documents verified on the call",
                  diff: [{ field: "status", before: "review", after: "published" }],
                },
                {
                  id: "sample-2",
                  action: "tutor.rate",
                  actor: "arjun.lead",
                  at: "2026-11-01T09:00:00.000Z",
                  atLabel: "1 Nov 2026, 2:30 pm IST",
                  reason: null,
                  diff: [{ field: "hourlyRate", before: "1800", after: "2000" }],
                },
              ]}
            />
          </Panel>
          <Panel>
            <p className="mb-2 text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]">
              Shown read, so nothing here can mark your own notices. The live tray is the bell in the top bar.
            </p>
            <NotificationTray
              unread={0}
              notices={[
                {
                  id: "sample-1",
                  title: "Refund awaiting approval",
                  href: null,
                  unread: false,
                  urgent: false,
                  time: <Timestamp value="2026-11-07T10:00:00Z" />,
                },
              ]}
            />
          </Panel>
        </div>
      </Section>
    </AdminShell>
  );
}
