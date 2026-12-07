"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { AccessDeniedError, isUnmigratedSchemaError, requireCapability } from "../../_lib/access";
import { AuditRequiredError, mutateAs } from "../../_lib/audit";
import { isPlaceholderUserId } from "../../_lib/threads";
import { REPORT_QUEUE_PATH, reportsInThread } from "../message-reports";

/**
 * Closing a message report.
 *
 * Returns `{ ok }` or `{ error }` and never throws, like every console action:
 * a thrown server action reaches the browser as an opaque digest, and the
 * operator closing a safety report must know whether it closed.
 *
 * "use server" means this file may export async functions and nothing else;
 * the schema and the sentinel below are module locals for that reason.
 */

export type ResolveReportResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Every rule carries its message — the bundled zod says "Invalid input"
 * otherwise, which tells the operator nothing about which field is wrong.
 *
 * The resolution is required and has a floor because the database requires
 * it too: a closed report must carry a date and words saying what was done
 * (`MessageReport_resolved_stamped`). Checked here first so the operator gets
 * this sentence rather than a raw CHECK violation.
 */
const resolveSchema = z.object({
  reportId: z.string({ message: "Which report?" }).trim().min(1, { message: "Which report?" }),
  threadId: z.string({ message: "Which conversation?" }).trim().min(1, { message: "Which conversation?" }).optional(),
  outcome: z.enum(["actioned", "dismissed"], { message: "Choose whether it was acted on or dismissed." }),
  resolution: z
    .string({ message: "Write what was done." })
    .trim()
    .min(8, { message: "Write what was done in at least 8 characters — it is the record somebody audits." })
    .max(2000, { message: "Keep the resolution under 2,000 characters." }),
});

/** Thrown inside the audited transaction so a no-op leaves no audit row. */
class AlreadyClosed extends Error {}

/**
 * Close one open report as actioned or dismissed.
 *
 * `convos.send` rather than `convos.view`: reading a conversation is not the
 * same as deciding what a complaint about it amounted to, and the viewer level
 * holds only the first.
 *
 * The write is a guarded `updateMany` on `status: "open"`, the house rule for
 * a once-only transition. Two operators closing the same report at once both
 * pass any read-then-write check; here the second one matches nothing, and
 * nobody's resolution is silently replaced by somebody else's.
 *
 * From a conversation's page the report must also be one that page shows —
 * the same `reportsInThread` scope it reads with — so a stale page cannot close
 * a report it was never showing. The queue shows every report and sends no
 * thread, so there the open-status guard is the whole guard.
 */
export async function resolveReportAction(form: FormData): Promise<ResolveReportResult> {
  try {
    const ctx = await requireCapability("convos.send");
    const parsed = resolveSchema.safeParse({
      reportId: form.get("reportId"),
      threadId: form.get("threadId") ?? undefined,
      outcome: form.get("outcome"),
      resolution: form.get("resolution"),
    });
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
    }
    const { reportId, threadId, outcome, resolution } = parsed.data;

    await mutateAs(ctx, {
      action: "message_report.resolve",
      entityType: "MessageReport",
      entityId: reportId,
      metadata: { threadId: threadId ?? null, outcome },
      run: async (tx) => {
        const closed = await tx.messageReport.updateMany({
          where: { id: reportId, status: "open", ...(threadId ? reportsInThread(threadId) : {}) },
          data: {
            status: outcome,
            resolution,
            resolvedAt: new Date(),
            // An `env:` sign-in has no User row to point at.
            resolvedById: isPlaceholderUserId(ctx.userId) ? null : ctx.userId,
          },
        });
        if (closed.count === 0) throw new AlreadyClosed();
        return { outcome, resolution };
      },
    });

    revalidatePath(REPORT_QUEUE_PATH);
    if (threadId) revalidatePath(`/admin/conversations/${threadId}`);
    return { ok: true, message: outcome === "actioned" ? "Closed as actioned." : "Closed as dismissed." };
  } catch (caught) {
    if (caught instanceof AlreadyClosed) {
      return { ok: false, error: "That report is already closed. Reload to see what was decided." };
    }
    if (caught instanceof AuditRequiredError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) return { ok: false, error: "You do not have access to do that." };
    if (isUnmigratedSchemaError(caught)) {
      return { ok: false, error: "Message reports are not available on this environment yet — the safety migration has not run." };
    }
    return { ok: false, error: caught instanceof Error ? caught.message : "Something went wrong." };
  }
}
