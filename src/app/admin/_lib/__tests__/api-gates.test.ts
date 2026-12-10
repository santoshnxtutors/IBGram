import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Structural tests over every admin API route.
 *
 * These exist because the capability gate is easy to write and easy to write
 * WRONG in a way no runtime test would catch: `requireCapabilityForApi`
 * returns either a staff context or a 404 Response, so a handler that forgets
 * `if (isResponse(ctx)) return ctx` carries on with a Response object as if it
 * were a context — the route looks gated, reads as gated in review, and admits
 * everyone.
 *
 * Counting occurrences is not enough; the guard has to name the same variable
 * and run before first use. So these assertions read the source.
 */

const API_ROOT = path.join(process.cwd(), "src/app/admin/api");
/**
 * The look-alike: /api/admin/* is not /admin/api/*. Two ungated routes once
 * lived here, spending the OpenAI key and overwriting live SEO pages for
 * anyone who POSTed, because nothing walked this folder.
 */
const PUBLIC_ADMIN_ROOT = path.join(process.cwd(), "src/app/api/admin");
const CAPS_FILE = path.join(process.cwd(), "src/app/admin/_lib/capabilities.ts");

/**
 * Routes that legitimately hold no capability gate:
 *  - auth/*          you are not signed in yet, so there is no capability to hold
 *                    (auth/otp and auth/otp/resend are the emailed-code step of that sign-in;
 *                    auth/activity only refreshes the idle clock of the session it is sent with)
 *  - impersonation/* gated by requireConfirmed("impersonate", reason) instead
 */
const EXEMPT =
  /api[/\\](auth[/\\](login|logout|me|activity|otp([/\\]resend)?)|impersonation[/\\](start|stop))[/\\]route\.ts$/;

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

const FILES = [...routeFiles(API_ROOT), ...(existsSync(PUBLIC_ADMIN_ROOT) ? routeFiles(PUBLIC_ADMIN_ROOT) : [])];
const rel = (file: string) => path.relative(process.cwd(), file).split(path.sep).join("/");

/** The real Capability union, read from source, so a typo fails the test. */
const KNOWN_CAPABILITIES = new Set(
  (readFileSync(CAPS_FILE, "utf8").match(/"[a-z]+\.[a-z.]+"/g) ?? []).map((s) => s.slice(1, -1)),
);

type Gate = { file: string; line: number; name: string; capability: string; window: string };

function gatesIn(file: string): Gate[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const found: Gate[] = [];
  lines.forEach((line, index) => {
    const match = line.match(/const\s+(\w+)\s*=\s*await\s+requireCapabilityForApi\(\s*"([^"]+)"/);
    if (!match) return;
    found.push({
      file,
      line: index + 1,
      name: match[1]!,
      capability: match[2]!,
      // The guard must be adjacent. Three lines of slack covers a wrapped call.
      window: lines.slice(index + 1, index + 4).join("\n"),
    });
  });
  return found;
}

const ALL_GATES = FILES.flatMap(gatesIn);

describe("admin API capability gates", () => {
  it("finds gates to check at all (guards against a broken matcher silently passing)", () => {
    expect(FILES.length).toBeGreaterThan(40);
    expect(ALL_GATES.length).toBeGreaterThan(0);
    expect(KNOWN_CAPABILITIES.size).toBeGreaterThan(20);
  });

  it("every gate names a capability that actually exists", () => {
    const unknown = ALL_GATES.filter((g) => !KNOWN_CAPABILITIES.has(g.capability)).map(
      (g) => `${rel(g.file)}:${g.line} "${g.capability}"`,
    );
    expect(unknown).toEqual([]);
  });

  it("every gate is immediately followed by its own isResponse guard", () => {
    const unguarded = ALL_GATES.filter((g) => {
      const guard = new RegExp(
        `if\\s*\\(\\s*isResponse\\(\\s*${g.name}\\s*\\)\\s*\\)\\s*return\\s+${g.name}`,
      );
      return !guard.test(g.window);
    }).map((g) => `${rel(g.file)}:${g.line} (${g.capability} -> ${g.name})`);
    expect(unguarded).toEqual([]);
  });

  it("no gated route writes through prisma outside mutateAs", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("requireCapabilityForApi")) continue;
      for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
        const handler = src.match(new RegExp(`export async function ${verb}\\b[\\s\\S]*?\\n}`, "m"));
        if (!handler) continue;
        const body = handler[0];
        const writes =
          /prisma\.\w+\.(create|update|delete|upsert|createMany|updateMany|deleteMany)\b/.test(body);
        if (writes && !body.includes("mutateAs")) offenders.push(`${rel(file)} ${verb}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps requireAdminRequest — the gate adds to the session check, it does not replace it", () => {
    const missing = FILES.filter((file) => {
      const src = readFileSync(file, "utf8");
      return src.includes("requireCapabilityForApi") && !src.includes("requireAdminRequest");
    }).map(rel);
    expect(missing).toEqual([]);
  });

  it("every admin API route is gated, except the ones that cannot be", () => {
    const ungated = FILES.filter((file) => {
      const r = rel(file);
      return !EXEMPT.test(r) && !readFileSync(file, "utf8").includes("requireCapabilityForApi");
    }).map(rel);
    expect(ungated).toEqual([]);
  });

  it("`reading: true` appears only in non-mutating handlers", () => {
    // The flag skips the reason step-up. On a POST/PATCH/DELETE that would
    // silently drop the gate that makes privileged writes explainable.
    const offenders: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(file, "utf8");
      if (!src.includes("reading: true")) continue;
      for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
        const handler = src.match(new RegExp(`export async function ${verb}\\b[\\s\\S]*?\\n}`, "m"));
        if (handler?.[0].includes("reading: true")) offenders.push(`${rel(file)} ${verb}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("a content.edit handler that accepts status:published also checks publish rights", () => {
    // The CMS routes are gated on content.edit, because gating them on
    // content.publish would stop a manager editing a draft at all. That makes
    // `status: "published"` on the payload a way to publish without holding
    // content.publish, unless the handler checks separately after parsing.
    //
    // Scoped to content.edit on purpose. Elsewhere publishing belongs to a
    // different capability and is already correctly gated by it: a job posting
    // is content.edit (content.publish to publish it), a testimonial or tutor review is reviews.moderate, a
    // tutor reach page is tutors.edit. Those must NOT require content.publish.
    const leaks: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(file, "utf8");
      // No closing paren after the list: `z.enum([...], { message })` counts too.
      if (!/z\.enum\(\[[^\]]*"published"[^\]]*\]/.test(src)) continue;

      for (const verb of ["POST", "PUT", "PATCH"]) {
        const handler = src.match(new RegExp(`export async function ${verb}\\b[\\s\\S]*?\\n}`, "m"));
        if (!handler) continue;
        const body = handler[0];
        if (!body.includes('requireCapabilityForApi("content.edit")')) continue;
        if (!body.includes("refusePublishWithoutRights")) leaks.push(`${rel(file)} ${verb}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it("reason-gated capabilities read a reason from the request", () => {
    // access.manage and money.approve are reason-gated in capabilities.ts; a gate
    // that passes no reason can never satisfy requireConfirmed, so the route is
    // either dead or the reason is being invented server-side.
    const REASON_GATED = ["access.manage", "money.approve"];
    const bad: string[] = [];
    for (const gate of ALL_GATES) {
      if (!REASON_GATED.includes(gate.capability)) continue;
      const src = readFileSync(gate.file, "utf8");
      if (!/reason/.test(src)) bad.push(`${rel(gate.file)}:${gate.line} (${gate.capability})`);
    }
    expect(bad).toEqual([]);
  });
});
