"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireCapability } from "../../_lib/access";
import { enqueueUrls, inspectAndRecord, inspectNextQueued, sampleCoverage } from "../../_lib/gsc-admin";

/**
 * Everything that spends URL Inspection quota, plus the queue itself.
 *
 * `"use server"` means this file may export async functions and NOTHING else.
 * The constants below are module locals for that reason.
 *
 * All four gate on `seo.manage` themselves. A server action is its own entry
 * point — reachable by anyone who can forge the request, with or without ever
 * loading the page that offers the button — so the page's gate protects
 * nothing here.
 *
 * None of them is `requireConfirmed`. The step-up exists for money and access
 * changes; these spend a free daily API allowance and write a row. Demanding
 * an eight-character sentence before an operator may inspect one URL would be
 * satisfied by typing "checking", which makes the audit trail worse, not
 * better. The audit row still records who, what and when.
 */

const QUEUE = "/admin/seo/index-queue";
const COVERAGE = "/admin/seo/coverage";
const INSPECT = "/admin/seo/inspect";

function back(path: string, result: { ok: boolean; detail?: string; error?: string }, extra = ""): never {
  const message = result.ok ? (result.detail ?? "Done.") : (result.error ?? "That did not work.");
  // Slashed: the app has `trailingSlash`, and the bare path costs a 308 hop.
  redirect(`${path}/?tone=${result.ok ? "ok" : "bad"}&msg=${encodeURIComponent(message)}${extra}`);
}

export async function enqueueUrlsAction(formData: FormData): Promise<void> {
  const ctx = await requireCapability("seo.manage");

  const urls = String(formData.get("urls") ?? "")
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const note = String(formData.get("note") ?? "").trim() || null;

  const result = await enqueueUrls(ctx, urls, note);
  revalidatePath(QUEUE);
  back(QUEUE, result);
}

export async function inspectQueuedAction(formData: FormData): Promise<void> {
  const ctx = await requireCapability("seo.manage");

  // Capped at 25 here and again at 50 in the loader. Each inspection is a
  // serial round-trip to Google, so an unbounded batch is a request that
  // never returns.
  const wanted = Math.max(1, Math.min(25, Number(formData.get("count")) || 10));

  const result = await inspectNextQueued(ctx, wanted);
  revalidatePath(QUEUE);
  back(QUEUE, result);
}

export async function sampleCoverageAction(formData: FormData): Promise<void> {
  const ctx = await requireCapability("seo.manage");

  const wanted = Math.max(1, Math.min(25, Number(formData.get("count")) || 10));

  const result = await sampleCoverage(ctx, wanted);
  revalidatePath(COVERAGE);
  back(COVERAGE, result);
}

export async function inspectOneAction(formData: FormData): Promise<void> {
  const ctx = await requireCapability("seo.manage");

  const url = String(formData.get("url") ?? "").trim();
  const result = await inspectAndRecord(ctx, [url], { action: "gsc.inspect.one" });

  revalidatePath(INSPECT);
  // The URL travels back so the board can show the row that was just written,
  // rather than inspecting again on render and spending the quota twice.
  back(INSPECT, result, `&url=${encodeURIComponent(url)}`);
}
