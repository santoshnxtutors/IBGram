"use client";

import { softDeleteTutorAction } from "../_lib/account-actions";
import { ReasonActionButton } from "../_ui/ReasonActionButton";
import { scheduleAccountDeletionAction } from "../system/deletions/actions";

/**
 * Deletes a student or tutor account, recoverably, behind a typed reason.
 *
 * This used to be a hard delete with no backup. Now a tutor with a live
 * profile goes through the recoverable soft delete (off the public site at
 * once, restorable for 30 days from Pending deletions or its record), and any
 * other account gets the same 30-day window a self-service deletion has: it is
 * signed out and suspended, and erased on the date unless someone cancels.
 */
export function DeleteAccountButton({
  userId,
  name,
  isTutor,
  tutorId = null,
}: {
  userId: string;
  name: string;
  /** Only changes the wording when there is no tutor profile to delete. */
  isTutor: boolean;
  /** The live tutor profile, when there is one: it is deleted recoverably instead. */
  tutorId?: string | null;
}) {
  if (tutorId) {
    return (
      <ReasonActionButton
        label="Delete tutor…"
        title={`Delete ${name}`}
        detail="The profile comes off the public site at once and every session is revoked. You can restore it for 30 days from Pending deletions or the tutor's record; after that it is erased for good."
        confirmLabel="Delete"
        requireTyped="DELETE"
        tone="danger"
        fields={{ tutorId }}
        action={(form) => softDeleteTutorAction({ tutorId: String(form.get("tutorId") ?? ""), reason: String(form.get("reason") ?? "") })}
      />
    );
  }

  return (
    <ReasonActionButton
      label="Delete account…"
      title={`Delete ${name}`}
      detail={`They are signed out and can no longer sign in. The ${isTutor ? "tutor login" : "account and student profile"} is erased in 30 days unless you cancel it on Pending deletions; payment records are kept.`}
      confirmLabel="Schedule deletion"
      requireTyped="DELETE"
      tone="danger"
      fields={{ userId }}
      action={scheduleAccountDeletionAction}
    />
  );
}
