import { getStaffContext } from "../_lib/access";
import { currentImpersonationView, dashboardPathFor, viewAsSession } from "../_lib/impersonation";

/**
 * The undismissable banner shown while viewing as another user.
 *
 * Full width, danger red, and rendered above everything else: in the console
 * shell and in the dashboard layout. There is deliberately no close button —
 * the only way to remove it is Stop, so there is no state in which you are
 * seeing someone else's dashboard and the page looks normal.
 *
 * On the dashboard it reads the same honoured session `getServerUser()` used
 * (cached per request), so it shows exactly when the page was served as
 * someone else. In the console it shows the ticket this browser holds, if it
 * is the signed-in person's own.
 */
export async function ImpersonationBanner({ surface = "console" }: { surface?: "console" | "dashboard" }) {
  const ticket = surface === "dashboard" ? ((await viewAsSession())?.ticket ?? null) : await ownTicket();
  if (!ticket) return null;

  const dashboard = `${dashboardPathFor(ticket.targetKind)}/`;
  const link = { color: "#ffffff", textDecoration: "underline" } as const;

  return (
    <div
      role="alert"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[length:var(--ac-text-sm)] font-semibold"
      style={{ background: "var(--ac-danger)", color: "#ffffff" }}
    >
      <span>
        Viewing as <strong>{ticket.targetLabel}</strong>
        {surface === "dashboard" ? (
          ticket.canWrite ? (
            <span> — changes you make here WILL be saved to their account</span>
          ) : (
            <span> — read-only: anything that would save is refused</span>
          )
        ) : ticket.canWrite ? (
          <span> — changes you make on their dashboard WILL be saved to their account</span>
        ) : (
          <span> — their dashboard is read-only for you; console changes still save, marked as made while viewing</span>
        )}
        . Every page is logged against {ticket.actorUsername}.
        {surface === "dashboard" && (
          <span> Messages, unread counts, alerts and other panels your browser loads are not shown or saved.</span>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-3">
        <span style={{ opacity: 0.85 }}>{ticket.minutesLeft > 0 ? `${ticket.minutesLeft} min left` : "expiring"}</span>
        {surface === "dashboard" ? (
          <a href={ticket.returnTo} style={link}>
            Back to the console
          </a>
        ) : (
          <a href={dashboard} style={link}>
            Open their dashboard
          </a>
        )}
        <form action="/admin/api/impersonation/stop/" method="post">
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

/** The console's view: this browser's ticket, when it belongs to whoever is signed in. */
async function ownTicket() {
  const [ticket, ctx] = await Promise.all([currentImpersonationView(), getStaffContext()]);
  return ticket && ctx?.userId === ticket.actorUserId ? ticket : null;
}
