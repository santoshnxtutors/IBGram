import { redirect } from "next/navigation";

import { Timestamp } from "@/components/marks";
import { idleLeftMs, idleLimitMs, requireAdminSession } from "../_lib/admin-auth";
import { getStaffContext } from "../_lib/access";
import { myInbox } from "../_lib/notifications";
import { pinnedRailViews } from "../_lib/pinned-views";
import { railCounts } from "../_lib/rail-counts";
import { NAV_CAPABILITIES } from "../_ui/nav";
import { NotificationTray, type TrayNotice } from "../_ui/NotificationTray";
import { AdminBreadcrumbs, AdminRail } from "./AdminNav";
import { CommandPalette } from "./CommandPalette";
import { IdleWatch } from "./IdleWatch";
import { ImpersonationBanner } from "./ImpersonationBanner";
import { DensityToggle } from "./DensityToggle";
import { LogoutButton } from "./LogoutButton";
import { MobileAdminNav } from "./MobileAdminNav";

/** The newest few in the bell's tray; the inbox holds the rest. */
const TRAY_SIZE = 6;

export async function AdminShell({ children }: { children: React.ReactNode }) {
  const session = await requireAdminSession();
  // A valid cookie is not enough: getStaffContext also refuses a revoked or
  // expired Session row, paused or offboarded staff, and users with no
  // StaffMember. Without this, ungated pages (dashboard, imports, ui-gallery)
  // rendered for all of them.
  const ctx = await getStaffContext();
  if (!ctx) redirect("/admin/login");
  const held = NAV_CAPABILITIES.filter((capability) => (ctx.capabilities as ReadonlySet<string>).has(capability));
  // The bell follows the inbox's own gate, so it never opens onto a refusal.
  const bell = held.includes("convos.view");
  const [pinned, counted, inbox] = await Promise.all([
    pinnedRailViews(ctx),
    railCounts(ctx),
    bell ? myInbox(TRAY_SIZE) : null,
  ]);
  const counts = inbox && inbox.unread > 0 ? { ...counted, "/admin/inbox": { count: inbox.unread, label: "unread" } } : counted;
  const notices: TrayNotice[] = (inbox?.rows ?? []).map((row) => ({
    id: row.id,
    title: row.title,
    // Internal paths only (not `//host`): the tray renders it as a link.
    href: row.href && /^\/(?!\/)/.test(row.href) ? row.href : null,
    unread: row.readAt === null,
    urgent: row.priority === "urgent",
    time: <Timestamp value={row.createdAt} />,
  }));

  return (
    <div className="min-h-screen" style={{ background: "var(--ac-canvas)", color: "var(--ac-ink)" }}>
      {/* Above the rail and the bar: there is no layout in which you are
          impersonating and the page looks normal. */}
      <ImpersonationBanner />
      <IdleWatch idleSeconds={Math.round(idleLimitMs() / 1000)} idleLeftMs={await idleLeftMs()} />
      <div className="flex min-h-screen">
        <aside
          className="fixed inset-y-0 left-0 z-30 hidden w-[var(--ac-rail-w)] flex-col border-r lg:flex"
          style={{ background: "var(--ac-surface-2)", borderColor: "var(--ac-line)" }}
        >
          <AdminRail held={held} pinned={pinned} counts={counts} collapsible />
        </aside>

        <div className="min-w-0 flex-1 lg:pl-[var(--ac-rail-w)]">
          <header
            className="sticky top-0 z-20 flex h-[var(--ac-bar-h)] items-center gap-3 border-b px-3 sm:px-5"
            style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
          >
            <MobileAdminNav>
              <AdminRail held={held} pinned={pinned} counts={counts} />
            </MobileAdminNav>

            <div className="min-w-0 flex-1">
              <AdminBreadcrumbs />
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <CommandPalette />
              <DensityToggle />
              <EnvBadge />
              {inbox && <NotificationTray unread={inbox.unread} notices={notices} error={inbox.error} />}
              <SessionChip name={session.username} role={session.role} />
              <LogoutButton />
            </div>
          </header>

          <div className="px-3 py-5 sm:px-5 lg:px-6">{children}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * Marks which DATABASE the console is pointed at — not which build mode it was
 * compiled in.
 *
 * This previously read NODE_ENV, so `next dev` against the production database
 * showed a reassuring grey "Dev" chip. That is exactly the mistake the badge
 * exists to prevent: a local host in DATABASE_URL is the only safe case.
 */
function EnvBadge() {
  const dbHost = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? "").hostname;
    } catch {
      return "";
    }
  })();
  const isLocalDb = dbHost === "localhost" || dbHost === "127.0.0.1" || dbHost === "::1" || dbHost === "";
  const isProduction = !isLocalDb;
  return (
    <span
      className="ac-section hidden rounded-[var(--ac-radius-sm)] border px-2 py-1 md:inline-block"
      style={
        isProduction
          ? { borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }
          : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" }
      }
    >
      {isProduction ? "Live data" : "Local"}
    </span>
  );
}

/**
 * Initials only.
 *
 * ADMIN_USERNAME is often an email address, so the previous `title` attribute
 * put the signed-in admin's email into the HTML of every admin page — visible
 * in view-source, in any DOM scrape and in hover screenshots. The role is
 * announced to assistive tech; the identity itself belongs on the account page.
 */
function SessionChip({ name, role }: { name: string; role: string }) {
  const initials = name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "AD";
  return (
    <span
      className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold"
      style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }}
    >
      <span aria-hidden>{initials}</span>
      <span className="sr-only">Signed in as {role}</span>
    </span>
  );
}
