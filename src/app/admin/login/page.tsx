import { redirect } from "next/navigation";

import { getStaffContext } from "../_lib/access";
import { idleLimitMs } from "../_lib/admin-auth";
import { AdminLoginForm } from "../_components/AdminLoginForm";

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  // The inverse guard, on the same test AdminShell applies. Checking only the
  // cookie bounced a revoked or offboarded session between here and the shell
  // forever. A database failure shows the form rather than an error page.
  if (await getStaffContext().catch(() => null)) redirect("/admin/dashboard");

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--ac-canvas)] px-4 py-10 text-[var(--ac-ink)]">
      <div className="fixed inset-0 -z-10 bg-[radial-gradient(circle_at_20%_15%,rgba(16,185,129,0.18),transparent_28%),radial-gradient(circle_at_90%_10%,rgba(245,158,11,0.14),transparent_26%),linear-gradient(135deg,#070b12,#111827_62%,#070b12)]" />
      <div className="mx-auto flex w-full max-w-xl flex-col items-center text-center">
        <div className="mb-8 max-w-xl">
          <p className="text-xs font-black uppercase tracking-[0.24em] text-[var(--ac-ok)]">Private IB Gram operations</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight md:text-6xl">Premium control room</h1>
          <p className="mx-auto mt-3 max-w-lg text-base font-medium leading-7 text-[var(--ac-ink-2)]">Manage pages, tutors, locations, internal links and publishing checks without touching the public website UI.</p>
        </div>
        {reason === "idle" ? (
          <p role="status" className="mb-4 w-full max-w-md rounded-[var(--ac-radius-sm)] border px-3 py-2 text-left text-sm font-medium" style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}>
            You were signed out after {Math.round(idleLimitMs() / 60_000)} minutes without activity. Sign in again to carry on.
          </p>
        ) : null}
        <AdminLoginForm />
      </div>
    </main>
  );
}
