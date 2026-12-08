// @vitest-environment node
import { rmSync } from "node:fs";

import type { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * The anonymous "Join as tutor" form. Every refusal reaches the applicant word
 * for word, and nothing unbounded reaches the database. The database is mocked:
 * .env points DATABASE_URL at production.
 */

const db = vi.hoisted(() => ({
  jobApplication: { create: vi.fn(async () => ({ id: "application-1" })) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn() }));
vi.mock("@/lib/documents/private-root", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  return { PRIVATE_ROOT: mkdtempSync(path.join(tmpdir(), "tutor-applications-test-")) };
});

const { PRIVATE_ROOT } = await import("@/lib/documents/private-root");
const { POST } = await import("../route");

afterAll(() => rmSync(PRIVATE_ROOT, { recursive: true, force: true }));

const VALID = {
  firstName: "Asha",
  lastName: "Rao",
  email: "asha@example.com",
  phone: "+91 98100 00000",
  currentLocation: "Gurugram",
  country: "India",
  state: "Haryana",
  subjects: "Maths AA HL",
  highestQualification: "MSc Mathematics",
  consentAccepted: "true",
};

function apply(ip: string, fields: Record<string, string | string[] | null>) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...VALID, curricula: ["IB DP"], teachingModes: ["Online"], ...fields })) {
    if (value === null) continue;
    for (const one of Array.isArray(value) ? value : [value]) form.append(key, one);
  }
  const request = new Request("http://localhost/api/tutor-applications", { method: "POST", headers: { "x-real-ip": ip }, body: form });
  return POST(request as unknown as NextRequest);
}

describe("POST /api/tutor-applications", () => {
  it("names the missing field instead of answering 'Invalid input'", async () => {
    const response = await apply("203.0.113.21", { firstName: null });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "First name is required" });
  });

  it("refuses an unbounded list before anything is written", async () => {
    const response = await apply("203.0.113.22", { curricula: Array.from({ length: 500 }, (_, i) => `Board ${i}`) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Select at most 20 curricula" });
    expect(db.jobApplication.create).not.toHaveBeenCalled();
  });

  it("saves a real application, and never echoes a database error", async () => {
    expect((await apply("203.0.113.23", {})).status).toBe(200);
    expect(db.jobApplication.create).toHaveBeenCalledTimes(1);

    db.jobApplication.create.mockRejectedValueOnce(new Error('Invalid `prisma.jobApplication.create()` invocation: column "secret_internal" does not exist'));
    const failed = await apply("203.0.113.24", {});
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Could not save your application. Please try again." });
  });
});
