import Link from "next/link";

/**
 * The console's 404, which is also what a refusal looks like.
 *
 * `requireCapability` answers "not found" for a page someone may not open, so
 * this one page has to cover both without saying which: the same words for a
 * route that does not exist and for one that does but is not theirs.
 *
 * The gate calls `notFound()` before `AdminShell` can redirect a signed-out
 * request to the login page, so this renders for signed-out visitors too. It
 * reads no session and calls nothing that redirects: no shell, no rail, no
 * hint of what the console holds.
 */
export default function AdminNotFound() {
  return (
    <main className="grid min-h-screen place-items-center p-6" style={{ background: "var(--ac-canvas)" }}>
      <div
        className="w-full max-w-md rounded-[var(--ac-radius)] border p-6"
        style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
      >
        <h1 className="ac-title" style={{ color: "var(--ac-ink)" }}>
          This page doesn&apos;t exist, or you don&apos;t have access to it.
        </h1>
        <p className="mt-2" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
          If you need it, ask your manager or a Super Admin.
        </p>
        <Link
          href="/admin/dashboard"
          className="mt-5 inline-flex h-9 items-center rounded-[var(--ac-radius-sm)] px-3 font-semibold"
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)", fontSize: "var(--ac-text-sm)" }}
        >
          Go to the dashboard
        </Link>
      </div>
    </main>
  );
}
