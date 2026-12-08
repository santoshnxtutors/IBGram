"use server";

import { z } from "zod";

import { tableReady } from "@/lib/admin/schema-ready";
import { jobDefinition, recordJobRun, summariseResult } from "@/lib/platform/jobs";
import { AccessDeniedError, requireConfirmed } from "../_lib/access";
import { mutateAs } from "../_lib/audit";

/**
 * The platform console's two writes: pause or resume a scheduled job, and run
 * one now. Owner-only (`platform.view`), with a written reason on the audit
 * row, and only for the jobs the registry in `src/lib/platform/jobs.ts` marks
 * as safe — the server re-reads that, it never trusts the button.
 */

export type JobActionResult = { ok: true; message: string } | { ok: false; error: string };

const key = z
  .string({ message: "Which job?" })
  .trim()
  .min(1, "Which job?")
  .max(64, "That job does not exist.");
const reason = z
  .string({ message: "Write a reason." })
  .trim()
  .min(8, "Write a reason of at least 8 characters.")
  .max(500, "Keep the reason under 500 characters.");

const pauseSchema = z.object({
  key,
  paused: z.boolean({ message: "Pause or resume?" }),
  reason,
});
const runSchema = z.object({ key, reason });

async function confirmOwner(text: string) {
  try {
    return await requireConfirmed("platform.view", text);
  } catch (caught) {
    if (caught instanceof AccessDeniedError) return null;
    throw caught;
  }
}

export async function setJobPausedAction(input: unknown): Promise<JobActionResult> {
  const parsed = pauseSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That request was not valid." };

  const job = jobDefinition(parsed.data.key);
  if (!job) return { ok: false, error: "That job does not exist." };
  if (!job.pausable) return { ok: false, error: `${job.label} cannot be paused: ${job.detail}` };

  const ctx = await confirmOwner(parsed.data.reason);
  if (!ctx) return { ok: false, error: "Write a reason of at least 8 characters." };

  if (!(await tableReady("PlatformJob"))) {
    return { ok: false, error: "Pausing needs migration 091, which has not been applied yet. Nothing was changed." };
  }

  const paused = parsed.data.paused;
  const now = new Date();
  const actor = ctx.userId.startsWith("env:") ? null : ctx.userId;

  await mutateAs(ctx, {
    action: paused ? "platform.job.pause" : "platform.job.resume",
    entityType: "PlatformJob",
    entityId: job.key,
    reason: parsed.data.reason,
    after: { paused },
    run: async (tx) => {
      const before = await tx.platformJob.findUnique({ where: { key: job.key }, select: { paused: true } });
      await tx.platformJob.upsert({
        where: { key: job.key },
        create: { key: job.key, paused, pausedAt: paused ? now : null, pausedById: paused ? actor : null },
        update: { paused, pausedAt: paused ? now : null, pausedById: paused ? actor : null },
        select: { key: true },
      });
      return { paused, was: before?.paused ?? false };
    },
  });

  return {
    ok: true,
    message: paused
      ? `${job.label} is paused. The tick skips it until somebody resumes it.`
      : `${job.label} runs again from the next tick.`,
  };
}

export async function runJobNowAction(input: unknown): Promise<JobActionResult> {
  const parsed = runSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That request was not valid." };

  const job = jobDefinition(parsed.data.key);
  if (!job) return { ok: false, error: "That job does not exist." };
  const run = job.run;
  if (!run) return { ok: false, error: `${job.label} only runs on its clock: ${job.detail}` };

  const ctx = await confirmOwner(parsed.data.reason);
  if (!ctx) return { ok: false, error: "Write a reason of at least 8 characters." };

  // The audit row first: a run that crashes the request is still on record.
  await mutateAs(ctx, {
    action: "platform.job.run",
    entityType: "PlatformJob",
    entityId: job.key,
    reason: parsed.data.reason,
    metadata: { label: job.label },
    run: async () => ({ requested: job.key }),
  });

  try {
    const result = await recordJobRun(job.key, () => run(new Date()));
    if (result === null) return { ok: false, error: `${job.label} is paused, so it did not run. Resume it first.` };
    return { ok: true, message: `${job.label} ran${summariseResult(result) ? `: ${summariseResult(result)}` : "."}` };
  } catch (error) {
    return {
      ok: false,
      error: `${job.label} failed: ${error instanceof Error ? error.message : String(error)}. The failure is recorded on the job.`,
    };
  }
}
