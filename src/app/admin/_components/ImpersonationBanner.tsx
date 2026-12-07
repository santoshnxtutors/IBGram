import { currentImpersonationView } from "../_lib/impersonation";

/**
 * The undismissable banner shown while viewing as another user.
 *
 * Full width, danger red, and rendered above everything else in the shell.
 * There is deliberately no close button: the only way to remove it is to stop
 * impersonating, so there is no state in which you are seeing someone else's
 * data and the page looks normal.
 */
export async function ImpersonationBanner() {
  const ticket = await currentImpersonationView();
  if (!ticket) return null;
  const { minutesLeft } = ticket;

  return (
    <div
      role="alert"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[length:var(--ac-text-sm)] font-semibold"
      style={{ background: "var(--ac-danger)", color: "#ffffff" }}
    >
      <span>
        Viewing as <strong>{ticket.targetLabel}</strong>
        {ticket.canWrite ? (
          <span> — changes you make WILL be saved to their account</span>
        ) : (
          <span> — read-only, nothing you do here is saved</span>
        )}
        . Signed in as {ticket.actorUsername}.
      </span>
      <span className="flex items-center gap-3">
        <span style={{ opacity: 0.85 }}>
          {minutesLeft > 0 ? `${minutesLeft} min left` : "expiring"}
        </span>
        <form action="/admin/api/impersonation/stop" method="post">
          <button
            type="submit"
            className="rounded-[var(--ac-radius-sm)] px-3 py-1 text-[length:var(--ac-text-xs)] font-bold"
            style={{ background: "#ffffff", color: "var(--ac-danger)" }}
          >
            Stop
          </button>
        </form>
      </span>
    </div>
  );
}
