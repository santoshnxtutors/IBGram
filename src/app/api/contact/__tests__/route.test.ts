/**
 * @vitest-environment node
 */
import type { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The public contact form: every accepted POST becomes a routed Lead with an
 * SLA clock, so it is limited per address, and the address is the one nginx
 * saw, never the first X-Forwarded-For entry (the client writes that).
 */

const create = vi.hoisted(() =>
  vi.fn<(args: { data: Record<string, unknown> }) => Promise<{ id: string }>>(async () => ({ id: "lead-1" })),
);

vi.mock("@/lib/db", () => ({ prisma: { contactLead: { create } } }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn(async () => ({})) }));

const { POST } = await import("../route");

const send = (ip: string) =>
  POST(
    new Request("http://localhost/api/contact/", {
      method: "POST",
      headers: { "x-forwarded-for": `1.1.1.1, ${ip}`, "x-real-ip": ip },
      body: JSON.stringify({ name: "Asha", email: "asha@example.com", message: "Need an IB maths tutor." }),
    }) as unknown as NextRequest,
  );

describe("POST /api/contact/", () => {
  it("records the address nginx saw, not the one the client wrote first", async () => {
    expect((await send("9.9.9.9")).status).toBe(200);
    expect(create.mock.calls[0]![0].data.ipAddress).toBe("9.9.9.9");
  });

  it("answers the 6th enquiry from one address inside the hour with 429, and stores nothing", async () => {
    for (let i = 0; i < 5; i++) expect((await send("8.8.8.8")).status).toBe(200);
    create.mockClear();

    expect((await send("8.8.8.8")).status).toBe(429);
    expect(create).not.toHaveBeenCalled();
    // Another address is untouched.
    expect((await send("7.7.7.7")).status).toBe(200);
  });
});
