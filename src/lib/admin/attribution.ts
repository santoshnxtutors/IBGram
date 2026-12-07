/**
 * Who a cancellation is attributed to (`TeachingSession.cancelledBy`).
 * Attribution is the CAUSE, not the clicker: an operator cancelling because
 * the tutor asked records "tutor", which is what tutor quality counts.
 */
export type CancelledBy = "student" | "tutor" | "admin" | "system";

/** The admin cancel dialog's reasons -> attribution. */
export function cancelledByFromAdminReason(reason: "student" | "tutor" | "operations" | "no-show"): CancelledBy {
  if (reason === "student") return "student";
  if (reason === "tutor") return "tutor";
  // "Nobody joined" blames no one: it is recorded, not counted against either side.
  if (reason === "no-show") return "system";
  return "admin";
}

/** Attendance that ends a class cancelled: the tutor side is checked first, as `resolveAttendance` does. */
export function cancelledByFromAttendance(tutor: string, sessionStatus: string): CancelledBy | null {
  if (sessionStatus !== "cancelled" && sessionStatus !== "no_show") return null;
  if (tutor === "absent" || tutor === "excused") return "tutor";
  return "student";
}

export function cancelledByLabel(value: string | null | undefined): string | null {
  switch (value) {
    case "student":
      return "Cancelled by the family";
    case "tutor":
      return "Cancelled by the tutor";
    case "admin":
      return "Cancelled by IB Gram";
    case "system":
      return "Cancelled automatically";
    default:
      return null;
  }
}
