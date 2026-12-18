/**
 * Writes the gated Resources posts in scripts/resources-blogs/posts/<slug>.md into the database,
 * as general posts (country null, so /blog/<slug>/).
 *
 *   npx tsx --env-file=.env scripts/resources-blogs/write.ts                     dry run
 *   npx tsx --env-file=.env scripts/resources-blogs/write.ts --write             upsert as drafts
 *   npx tsx --env-file=.env scripts/resources-blogs/write.ts --write --publish   upsert and publish
 *   add --force to overwrite rows that are no longer drafts (admin edits are lost)
 *
 * THIS TALKS TO THE LIVE DATABASE.
 * - only a file the gate passed, unchanged since the gate read it (same hash), whose filename is a
 *   plan.json slug and whose header slug matches it;
 * - --publish publishes only posts whose /blog/ links all resolve to a live or co-published post;
 *   the rest are written as drafts and listed, so no link 404s;
 * - a row that is no longer a draft keeps its content and status unless --force; --force never
 *   changes its status. publishedAt is never moved.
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

/** Blog category (by slug) for each plan cluster. */
const CATEGORY: Record<string, string> = { igcse: "igcse-revision", "ib-aa-sl": "dp-planning", "ib-ia": "dp-planning" };
const categoryFor = (cluster: string, slug: string) =>
  slug === "help-your-child-with-myp" ? "parent-resources" : (CATEGORY[cluster] ?? "exam-strategy");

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

const plan = new Map((JSON.parse(readFileSync(join(HERE, "plan.json"), "utf8")) as { slug: string; cluster: string }[]).map((p) => [p.slug, p.cluster]));

/** The gate is the source of truth: slug -> hash of the exact text it passed. */
function gatePasses(): Map<string, string> {
  const out = execFileSync("npx", ["tsx", JSON.stringify(join(HERE, "check.ts")), "--all", "--hashes"], {
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Map([...out.matchAll(/^PASS (\S+) ([0-9a-f]{64})$/gm)].map((m) => [m[1], m[2]]));
}

/** Read after the gate, and keep a file only if it is byte-for-byte what the gate passed. */
function load(passes: Map<string, string>): { posts: Post[]; skipped: string[] } {
  const posts: Post[] = [];
  const skipped: string[] = [];
  for (const f of readdirSync(POSTS).filter((f) => f.endsWith(".md"))) {
    const slug = f.replace(/\.md$/, "");
    const raw = readFileSync(join(POSTS, f), "utf8").replace(/\r\n/g, "\n");
    const hash = createHash("sha256").update(raw).digest("hex");
    const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    const reason = !plan.has(slug)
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

/** Drop any post that links a /blog/ path which is neither live nor co-published, until nothing changes. */
function publishable(posts: Post[], live: Set<string>): Set<string> {
  const set = new Set(posts.map((p) => p.slug));
  for (let changed = true; changed; ) {
    changed = false;
    for (const p of posts) {
      if (!set.has(p.slug)) continue;
      const targets = [...p.body.matchAll(/\]\((\/blog\/[^)\s#?]*)[^)]*\)/g)].map((m) => m[1]);
      if (targets.some((t) => t !== "/blog/" && !live.has(t) && !(/^\/blog\/([^/]+)\/$/.test(t) && set.has(t.split("/")[2])))) {
        set.delete(p.slug);
        changed = true;
      }
    }
  }
  return set;
}

async function main(): Promise<void> {
  const { posts, skipped } = load(gatePasses());
  const categories = new Map((await db.blogCategory.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));
  for (const slug of new Set([...plan].map(([s, c]) => categoryFor(c, s)))) {
    if (!categories.has(slug)) throw new Error(`no BlogCategory "${slug}": nothing written`);
  }
  const published = await db.blogPost.findMany({ where: { status: "published" }, select: { slug: true, country: true } });
  const live = new Set(published.map((r) => (r.country ? `/blog/${r.country}/${r.slug}/` : `/blog/${r.slug}/`)));
  const toPublish = PUBLISH ? publishable(posts, live) : new Set<string>();
  const held = PUBLISH ? posts.filter((p) => !toPublish.has(p.slug)).map((p) => p.slug) : [];

  const tally = { create: 0, update: 0, publish: 0, kept: 0 };
  for (const p of posts) {
    const words = p.body.split(/\s+/).filter(Boolean).length;
    const existing = await db.blogPost.findUnique({ where: { slug: p.slug }, select: { id: true, status: true, publishedAt: true, country: true } });
    if (existing && existing.country !== null) throw new Error(`${p.slug} already exists under /blog/${existing.country}/: nothing more written`);
    const isDraft = !existing || existing.status === "draft";
    if (existing && !isDraft && !FORCE) {
      tally.kept++;
      console.log(`kept    ${existing.status.padEnd(9)} ${p.slug} (not a draft; --force overwrites)`);
      continue;
    }
    const publish = isDraft && toPublish.has(p.slug);
    console.log(`${existing ? "update" : "create"}  ${String(words).padStart(5)}w ${publish ? "publish " : "draft   "} ${p.slug}`);
    if (existing) tally.update++;
    else tally.create++;
    if (publish) tally.publish++;
    if (!WRITE) continue;
    const data = {
      title: p.title,
      excerpt: p.excerpt,
      body: p.body,
      country: null,
      metaTitle: p.metaTitle,
      metaDescription: p.metaDescription,
      metaKeywords: p.metaKeywords,
      tags: p.tags,
      // null keeps the editorial byline an Organization in the schema (a name becomes a Person).
      authorName: null,
      categoryId: categories.get(categoryFor(plan.get(p.slug)!, p.slug))!,
      readingTimeMinutes: Math.max(1, Math.round(words / 200)),
      ...(publish ? { status: "published" as const, publishedAt: existing?.publishedAt ?? new Date() } : {}),
    };
    if (existing) await db.blogPost.update({ where: { id: existing.id }, data });
    else await db.blogPost.create({ data: { slug: p.slug, status: "draft", ...data } });
  }
  console.log(
    `\n${WRITE ? "WROTE" : "DRY RUN"}: ${tally.create} to create, ${tally.update} to update, ${tally.publish} to publish, ${tally.kept} kept as they are`,
  );
  if (held.length) console.log(`drafts only, they link a /blog/ post that is not live: ${held.join(" ")}`);
  if (skipped.length) console.log(`not written: ${skipped.join(", ")}`);
  if (!WRITE) console.log("re-run with --write (drafts) or --write --publish");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
