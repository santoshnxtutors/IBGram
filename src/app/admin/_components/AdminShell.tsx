import { redirect } from "next/navigation";

import { requireAdminSession } from "../_lib/admin-auth";
import { getStaffContext } from "../_lib/access";
import { pinnedRailViews } from "../_lib/pinned-views";
import { NAV_CAPABILITIES } from "../_ui/nav";
import { AdminBreadcrumbs, AdminRail } from "./AdminNav";
import { CommandPalette } from "./CommandPalette";
import { ImpersonationBanner } from "./ImpersonationBanner";
import { DensityToggle } from "./DensityToggle";
import { LogoutButton } from "./LogoutButton";
import { MobileAdminNav } from "./MobileAdminNav";

export async function AdminShell({ children }: { children: React.ReactNode }) {
  const session = await requireAdminSession();
  // A valid cookie is not enough: getStaffContext also refuses a revoked or
  // expired Session row, paused or offboarded staff, and users with no
  // StaffMember. Without this, ungated pages (dashboard, imports, ui-gallery)
  // rendered for all of them.
  const ctx = await getStaffContext();
  if (!ctx) redirect("/admin/login");
  const held = NAV_CAPABILITIES.filter((capability) => (ctx.capabilities as ReadonlySet<string>).has(capability));
  const pinned = await pinnedRailViews(ctx);

  return (
    <div className="min-h-screen" style={{ background: "var(--ac-canvas)", color: "var(--ac-ink)" }}>
      {/* Above the rail and the bar: there is no layout in which you are
          impersonating and the page looks normal. */}
      <ImpersonationBanner />
      <div className="flex min-h-screen">
        <aside
          className="fixed inset-y-0 left-0 z-30 hidden w-[var(--ac-rail-w)] flex-col border-r lg:flex"
          style={{ background: "var(--ac-surface-2)", borderColor: "var(--ac-line)" }}
        >
          <AdminRail held={held} pinned={pinned} />
        </aside>

        <div className="min-w-0 flex-1 lg:pl-[var(--ac-rail-w)]">
          <header
            className="sticky top-0 z-20 flex h-[var(--ac-bar-h)] items-center gap-3 border-b px-3 sm:px-5"
            style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
          >
            <MobileAdminNav>
              <AdminRail held={held} pinned={pinned} />
            </MobileAdminNav>

            <div className="min-w-0 flex-1">
              <AdminBreadcrumbs />
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <CommandPalette />
              <DensityToggle />
              <EnvBadge />
              <SessionChip name={session.username} role={session.role} />
              <LogoutButton />
            </div>
          </header>

          <main className="px-3 py-5 sm:px-5 lg:px-6">{children}</main>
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
