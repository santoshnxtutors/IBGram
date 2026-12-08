import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ALLOWED_REVALIDATION_TAGS, TUTOR_TAG_PREFIX } from "@/lib/cache/cache-tags";
import { normalizeRevalidationPath, type RevalidationTargets } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, FANOUT_HEADER, jsonNoStore } from "@/lib/cache/revalidation";

export const dynamic = "force-dynamic";

const bodySchema = z
  .object({
    path: z.string().optional(),
    paths: z.array(z.string()).max(50).optional(),
    tag: z.string().optional(),
    tags: z.array(z.string()).max(50).optional(),
    reason: z.string().max(300).optional(),
    /** Expire the tags at once instead of stale-while-revalidate (applyRevalidationTargets' expireNow). */
    expireNow: z.boolean({ message: "expireNow must be true or false." }).optional(),
  })
  .refine((value) => value.path || value.paths?.length || value.tag || value.tags?.length, {
    message: "At least one path or tag is required.",
  });

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time. Hashed first because timingSafeEqual throws on unequal lengths. */
function hasValidSecret(request: NextRequest): boolean {
  const expected = process.env.REVALIDATION_SECRET?.trim();
  if (!expected) return false;
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  const header = request.headers.get("x-revalidation-secret")?.trim();
  return [bearer, header].some((given) => given !== undefined && timingSafeEqual(digest(given), digest(expected)));
}

function isAllowedTag(tag: string): boolean {
  return ALLOWED_REVALIDATION_TAGS.has(tag) || tag.startsWith("cms:tutor-reviews:") || tag.startsWith(TUTOR_TAG_PREFIX);
}

function normalizePathList(values: Array<string | undefined>): string[] {
  const paths = values
    .map((value) => normalizeRevalidationPath(value))
    .filter((value): value is string => Boolean(value));

  for (const path of paths) {
    if (path.length > 1024) throw new Error("Path is too long.");
    if (!path.startsWith("/")) throw new Error("Path must start with /.");
    if (path.startsWith("//")) throw new Error("Path must be a relative site path.");
  }

  return [...new Set(paths)];
}

function normalizeTagList(values: Array<string | undefined>): string[] {
  const tags = values.map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  for (const tag of tags) {
    if (!isAllowedTag(tag)) throw new Error(`Tag is not allowed: ${tag}`);
    if (tag.length > 256) throw new Error("Tag is too long.");
  }
  return [...new Set(tags)];
}

export async function POST(request: NextRequest) {
  // The secret only. A signed admin cookie used to be enough, any account could
  // mint one, and each call purges up to 50 tags site-wide. Nothing sent the
  // cookie here anyway: it is scoped to path=/admin.
  if (!hasValidSecret(request)) {
    return jsonNoStore({ error: "Unauthorized revalidation request." }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? "Invalid revalidation payload." },
      { status: 400 },
    );
  }

  try {
    const paths = normalizePathList([parsed.data.path, ...(parsed.data.paths ?? [])]);
    const tags = normalizeTagList([parsed.data.tag, ...(parsed.data.tags ?? [])]);
    const targets: RevalidationTargets = {
      paths,
      tags,
      reason: parsed.data.reason ?? "manual revalidation",
    };
    // A sibling instance relaying its own revalidation: apply it here, never relay it back.
    const applied = applyRevalidationTargets(targets, {
      fanOut: !request.headers.has(FANOUT_HEADER),
      expireNow: parsed.data.expireNow === true,
    });
    console.info("[revalidate]", applied.reason, { paths: applied.paths, tags: applied.tags });
    return jsonNoStore({ ok: true, revalidated: applied });
  } catch (error) {
    return jsonNoStore(
      { error: error instanceof Error ? error.message : "Revalidation failed." },
      { status: 400 },
    );
  }
}

