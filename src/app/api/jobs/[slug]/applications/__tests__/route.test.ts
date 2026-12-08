// @vitest-environment node
import { readdirSync, rmSync } from "node:fs";

import type { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * The anonymous job-application endpoint writes uploads to storage/private, on
 * the disk Postgres shares. It had no size or type check and no rate limit, so
 * a loop of large posts could fill that disk. The database is mocked: .env
 * points DATABASE_URL at production.
 */

const db = vi.hoisted(() => ({
  job: { findFirst: vi.fn() },
  jobApplication: { create: vi.fn(async () => ({ id: "application-1" })) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn() }));
vi.mock("@/lib/documents/private-root", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  return { PRIVATE_ROOT: mkdtempSync(path.join(tmpdir(), "job-applications-test-")) };
});

const { PRIVATE_ROOT } = await import("@/lib/documents/private-root");
const { POST } = await import("../route");

afterAll(() => rmSync(PRIVATE_ROOT, { recursive: true, force: true }));

function apply(ip: string, resume?: File) {
  const form = new FormData();
  form.set("firstName", "Asha");
  form.set("lastName", "Rao");
  form.set("email", "asha@example.com");
  form.set("consentAccepted", "true");
  if (resume) form.set("resume", resume);
  const request = new Request("http://localhost/api/jobs/maths-tutor/applications/", {
    method: "POST",
    headers: { "x-real-ip": ip },
    body: form,
  });
  return POST(request as unknown as NextRequest, { params: Promise.resolve({ slug: "maths-tutor" }) });
}

describe("POST /api/jobs/[slug]/applications", () => {
  it("refuses a 6MB resume before anything reaches the disk", async () => {
    db.job.findFirst.mockResolvedValue({ id: "job-1", title: "Maths tutor", slug: "maths-tutor" });
    const big = new File([new Uint8Array(6 * 1024 * 1024)], "cv.pdf", { type: "application/pdf" });

    const response = await apply("203.0.113.1", big);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "File is larger than 5MB" });
    expect(readdirSync(PRIVATE_ROOT)).toEqual([]);
    expect(db.jobApplication.create).not.toHaveBeenCalled();
  });

  it("refuses an oversized text field with a sentence, and never echoes a database error", async () => {
    db.job.findFirst.mockResolvedValue({ id: "job-1", title: "Maths tutor", slug: "maths-tutor" });
    const resume = () => new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" });
    const post = (extra: Record<string, string>) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ firstName: "Asha", lastName: "Rao", email: "asha@example.com", consentAccepted: "true", ...extra })) form.set(key, value);
      form.set("resume", resume());
      return POST(new Request("http://localhost/api/jobs/maths-tutor/applications/", { method: "POST", headers: { "x-real-ip": "203.0.113.3" }, body: form }) as unknown as NextRequest, {
        params: Promise.resolve({ slug: "maths-tutor" }),
      });
    };

    const long = await post({ currentRole: "x".repeat(5000) });
    expect(long.status).toBe(400);
    expect(await long.json()).toEqual({ error: "Current role is too long" });
    expect(db.jobApplication.create).not.toHaveBeenCalled();

    db.jobApplication.create.mockRejectedValueOnce(new Error('Invalid `prisma.jobApplication.create()` invocation: column "secret_internal" does not exist'));
    const failed = await post({});
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Could not save your application. Please try again." });
  });

  it("stops the sixth submission from one address", async () => {
    db.job.findFirst.mockResolvedValue(null);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await apply("203.0.113.2")).status);
    expect(statuses).toEqual([404, 404, 404, 404, 404, 429]);
  });
});
