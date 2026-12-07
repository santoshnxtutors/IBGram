"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { AccessDeniedError, requireCapability } from "../_lib/access";
import { AuditRequiredError } from "../_lib/audit";
import {
  GENERATOR_MAX_ITEMS,
  describeQueueError,
  enqueueGeneratorJob,
  runNextGeneratorItem,
  type GeneratorSpec,
  type RunStep,
} from "../_lib/generator-queue";

/**
 * The two writes behind the generator queue.
 *
 * Neither throws: a thrown server action arrives in the browser as an opaque
 * digest, and the run loop driving these needs to know whether to keep going.
 */

const PAGE_TYPES = ["city", "area", "sector", "society", "school", "subject", "programme"] as const;

/** Every rule carries its own message; the bundled Zod says "Invalid input" otherwise. */
const enqueueSchema = z.object({
  pageType: z.enum(PAGE_TYPES, { message: "Choose a page type." }),
  cityName: z
    .string({ message: "Name the city." })
    .trim()
    .min(2, "Name the city — at least two characters."),
  serviceFocus: z
    .string({ message: "Say what the page is selling." })
    .trim()
    .min(3, "Say what the page is selling, e.g. “IB home tutoring”."),
  places: z
    .string({ message: "List the places, one per line." })
    .trim()
    .min(1, "List at least one place, one per line."),
});

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) return "You do not have the capability to run the generator.";
  return describeQueueError(caught);
}

function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

const PATH = "/admin/generator-jobs";

export async function enqueueGeneratorJobAction(
  form: FormData,
): Promise<{ ok: true; jobId: string; queued: number } | { ok: false; error: string }> {
  try {
    const ctx = await requireCapability("seo.manage");

    const parsed = enqueueSchema.safeParse({
      pageType: String(form.get("pageType") ?? ""),
      cityName: String(form.get("cityName") ?? ""),
      serviceFocus: String(form.get("serviceFocus") ?? ""),
      places: String(form.get("places") ?? ""),
    });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not valid." };

    const { pageType, cityName, serviceFocus, places } = parsed.data;

    // One place per line, de-duplicated case-insensitively: a list pasted from
    // a spreadsheet repeats, and two identical specs would generate two
    // identical pages and then gate the second against the first, which reads
    // as a content problem rather than as a pasted duplicate.
    const seen = new Set<string>();
    const specs: GeneratorSpec[] = [];
    for (const line of places.split(/\r?\n/)) {
      const place = line.trim();
      if (!place) continue;
      const fingerprint = place.toLowerCase();
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);

      const isCityItself = fingerprint === cityName.trim().toLowerCase();
      specs.push({
        pageType,
        cityName,
        localityName: isCityItself ? undefined : place,
        primaryKeyword: `${serviceFocus} in ${place}`,
        serviceFocus,
      });
    }

    if (specs.length === 0) return { ok: false, error: "No places survived — every line was blank." };
    if (specs.length > GENERATOR_MAX_ITEMS) {
      return {
        ok: false,
        error: `That is ${specs.length} pages. A run is capped at ${GENERATOR_MAX_ITEMS} — split it.`,
      };
    }

    const result = await enqueueGeneratorJob(ctx, specs);
    if (!result.ok) return result;

    revalidatePath(PATH);
    return { ok: true, jobId: result.jobId, queued: specs.length };
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}

/** Generate the next queued page. The caller loops until it answers "finished". */
export async function runNextGeneratorItemAction(jobId: string): Promise<RunStep> {
  try {
    const ctx = await requireCapability("seo.manage");
    if (!jobId) return { status: "error", message: "Which run?" };
    const step = await runNextGeneratorItem(ctx, jobId);
    if (step.status === "finished") revalidatePath(PATH);
    return step;
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { status: "error", message: describe(caught) };
  }
}
