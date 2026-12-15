/**
 * Writes the gated NCR posts in scripts/ncr-blogs/posts/<slug>.md into the database.
 *
 *   npx tsx --env-file=.env scripts/ncr-blogs/write.ts                     dry run
 *   npx tsx --env-file=.env scripts/ncr-blogs/write.ts --write             upsert as drafts
 *   npx tsx --env-file=.env scripts/ncr-blogs/write.ts --write --publish   upsert and publish
 *   add --force to overwrite rows that are no longer drafts (admin edits are lost)
 *
 * THIS TALKS TO THE LIVE DATABASE. Posts use :::quiz and :::checklist blocks, so the renderer
 * that knows them must be deployed BEFORE --publish, or live pages show the raw syntax.
 *
 * What gets written:
 * - only a file the gate passed, unchanged since the gate read it (same hash), whose filename
 *   is a plan.json slug and whose header slug matches it;
 * - --publish publishes only posts whose /blog/<country>/ links all resolve to a live or
 *   co-published post; the rest are written as drafts and listed, so no link 404s;
 * - a row that is no longer a draft (published, in review, archived) keeps its content and
 *   status unless --force; --force never changes its status. publishedAt is never moved.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

const HERE = import.meta.dirname;
const POSTS = join(HERE, "posts");
const WRITE = process.argv.includes("--write");
const PUBLISH = process.argv.includes("--publish");
const FORCE = process.argv.includes("--force");
const db = new PrismaClient();

/** Fallback featured image per country: the closest-matching image already live on the old posts. */
const IMAGE_BY_COUNTRY: Record<string, string> = {
  gurgaon: "msflrw4b-183498c6-ChatGPT_Image_Aug_5__2026__10_13_34_AM.png",
  "delhi-ncr": "mqke3063-0f7383c6-images__5_.jpeg",
};

type Plan = { country: string; slug: string };
type Post = {
  slug: string;
  title: string;
  excerpt: string;
  metaTitle: string;
  metaDescription: string;
  metaKeywords: string[];
  tags: string[];
  body: string;
};

const plan: Plan[] = JSON.parse(readFileSync(join(HERE, "plan.json"), "utf8"));
const planCountry = new Map(plan.map((p) => [p.slug, p.country]));
const planSlugs = new Set(plan.map((p) => p.slug));
const oldSlugs = (JSON.parse(readFileSync(join(HERE, "existing.json"), "utf8")) as { slug: string }[]).map((e) => e.slug);

function gatePasses(): Map<string, string> {
  const out = execFileSync("npx", ["tsx", JSON.stringify(join(HERE, "check.ts")), "--all", "--hashes"], {
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Map([...out.matchAll(/^PASS (\S+) ([0-9a-f]{64})$/gm)].map((m) => [m[1], m[2]]));
}

function load(passes: Map<string, string>): { posts: Post[]; skipped: string[] } {
  const posts: Post[] = [];
  const skipped: string[] = [];
  for (const f of readdirSync(POSTS).filter((f) => f.endsWith(".md"))) {
    const slug = f.replace(/\.md$/, "");
    const raw = readFileSync(join(POSTS, f), "utf8").replace(/\r\n/g, "\n");
    const hash = createHash("sha256").update(raw).digest("hex");
    const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    const reason = !planSlugs.has(slug)
      ? "not in plan.json"
      : !passes.has(slug)
        ? "fails the gate"
        : passes.get(slug) !== hash
          ? "changed after the gate ran"
          : !m
            ? "no header"
            : null;
    if (reason) {
      skipped.push(`${slug} (${reason})`);
      continue;
    }
    const post = { ...JSON.parse(m![1]), body: m![2].trim() } as Post;
    if (post.slug !== slug) skipped.push(`${slug} (header slug ${post.slug})`);
    else posts.push(post);
  }
  return { posts, skipped };
}

/** Drop any post that links a /blog/<country>/ post which is neither live nor in the set, until nothing changes. */
function publishable(posts: Post[], live: Set<string>): Set<string> {
  const set = new Set(posts.map((p) => p.slug));
  for (let changed = true; changed; ) {
    changed = false;
    for (const p of posts) {
      if (!set.has(p.slug)) continue;
      const targets = [...p.body.matchAll(/\]\(\/blog\/(?:gurgaon|delhi-ncr)\/([^/)\s#?]+)\/[^)]*\)/g)].map((m) => m[1]);
      if (targets.some((t) => !set.has(t) && !live.has(t))) {
        set.delete(p.slug);
        changed = true;
      }
    }
  }
  return set;
}

async function main(): Promise<void> {
  const { posts, skipped } = load(gatePasses());
  const images = new Map<string, string>();
  for (const [country, filename] of Object.entries(IMAGE_BY_COUNTRY)) {
    const asset = await db.asset.findFirst({ where: { url: { endsWith: filename } }, select: { id: true } });
    if (!asset) throw new Error(`no Asset row for ${filename} (${country} fallback image): nothing written`);
    images.set(country, asset.id);
  }
  const livePublished = await db.blogPost.findMany({
    where: { status: "published", country: { in: ["gurgaon", "delhi-ncr"] } },
    select: { slug: true },
  });
  const live = new Set([...oldSlugs, ...livePublished.map((r) => r.slug)]);
  const toPublish = PUBLISH ? publishable(posts, live) : new Set<string>();
  const held = PUBLISH ? posts.filter((p) => !toPublish.has(p.slug)).map((p) => p.slug) : [];

  const tally = { create: 0, update: 0, publish: 0, kept: 0 };
  for (const p of posts) {
    const country = planCountry.get(p.slug)!;
    const words = p.body.split(/\s+/).filter(Boolean).length;
    const existing = await db.blogPost.findUnique({ where: { slug: p.slug }, select: { id: true, status: true, publishedAt: true } });
    const isDraft = !existing || existing.status === "draft";
    if (existing && !isDraft && !FORCE) {
      tally.kept++;
      console.log(`kept    ${existing.status.padEnd(9)} ${p.slug} (not a draft; --force overwrites)`);
      continue;
    }
    const publish = isDraft && toPublish.has(p.slug);
    console.log(`${existing ? "update" : "create"}  ${String(words).padStart(5)}w ${publish ? "publish " : "draft   "} ${country.padEnd(10)} ${p.slug}`);
    if (existing) tally.update++;
    else tally.create++;
    if (publish) tally.publish++;
    if (!WRITE) continue;
    const data = {
      title: p.title,
      excerpt: p.excerpt,
      body: p.body,
      country,
      metaTitle: p.metaTitle,
      metaDescription: p.metaDescription,
      metaKeywords: p.metaKeywords,
      tags: p.tags,
      authorName: null,
      featuredImageId: images.get(country)!,
      readingTimeMinutes: Math.max(1, Math.round(words / 200)),
      ...(publish ? { status: "published" as const, publishedAt: existing?.publishedAt ?? new Date() } : {}),
    };
    if (existing) await db.blogPost.update({ where: { id: existing.id }, data });
    else await db.blogPost.create({ data: { slug: p.slug, status: "draft", ...data } });
  }
  console.log(
    `\n${WRITE ? "WROTE" : "DRY RUN"}: ${tally.create} to create, ${tally.update} to update, ${tally.publish} to publish, ${tally.kept} kept as they are`,
  );
  if (held.length) console.log(`drafts only, they link a post that is not live: ${held.join(" ")}`);
  if (skipped.length) console.log(`not written: ${skipped.join(", ")}`);
  if (!WRITE) console.log("re-run with --write (drafts) or --write --publish");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
