/**
 * Small facts about a class that the tutor surfaces show and the tutor writes
 * record. Pure: no Prisma, no clock.
 */

/** Who a cancellation is attributed to — `TeachingSession.cancelledBy`. */
export const CANCELLED_BY = ["student", "tutor", "admin", "system"] as const;
export type CancelledBy = (typeof CANCELLED_BY)[number];

export const CANCELLED_BY_LABELS: Record<CancelledBy, string> = {
  student: "Cancelled by the family",
  tutor: "Cancelled by you",
  admin: "Cancelled by IB Gram",
  system: "Cancelled automatically",
};

export function cancelledByLabel(value: string | null | undefined): string | null {
  return value && (CANCELLED_BY as readonly string[]).includes(value) ? CANCELLED_BY_LABELS[value as CancelledBy] : null;
}

/**
 * What one earnings line paid for, in words.
 *
 * A payment linked to a class names the class; a package delivery names the
 * package lesson. Null when there is nothing to say beyond the row itself.
 */
export function coversLabel(input: {
  kind: "payment" | "package";
  session?: { subject: string; scheduledAt: Date } | null;
  packageSubject?: string | null;
}): string | null {
  const day = (at: Date) => at.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  if (input.kind === "package") {
    const what = input.packageSubject ? `${input.packageSubject} package` : "Package";
    return input.session ? `${what} · class on ${day(input.session.scheduledAt)}` : `${what} lesson`;
  }
  return input.session ? `Pays for ${input.session.subject} on ${day(input.session.scheduledAt)}` : null;
}
