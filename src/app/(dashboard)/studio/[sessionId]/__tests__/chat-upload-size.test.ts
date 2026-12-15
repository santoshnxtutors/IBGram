// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A file that is too big for the class chat, refused before it is read.
 *
 * `formData()` holds the whole upload in memory. Looking at the size only after
 * that would let a few people sending enormous files at once exhaust the server
 * everybody's lesson runs on.
 */

// One megabyte, so a file at the limit is cheap to make.
const LIMIT = 1024 * 1024;

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "u-student" })) }));
vi.mock("@/lib/chat/service", () => ({ ATTACHMENT_MAX_BYTES: LIMIT, MESSAGE_MAX: 4000, deleteMessage: vi.fn() }));
// No class by this id: a file that passes the size check is refused for that instead.
vi.mock("@/lib/db", () => ({ prisma: { studioRoom: { findUnique: vi.fn(async () => null) } } }));
vi.mock("@/lib/uploads", () => ({ storeUpload: vi.fn() }));

const { POST } = await import("../chat/route");

/** The route's answer to a file of `bytes`, and whether the upload was read to get it. */
async function send(bytes: number, contentLength?: (real: number) => string) {
  const form = new FormData();
  form.set("caption", "My working for question 4");
  form.set("file", new File([new Uint8Array(bytes)], "working.png", { type: "image/png" }));
  // Encoded by a real request, so the envelope is the size a browser's is.
  const encoded = new Request("https://ibgram.test/", { method: "POST", body: form });
  const body = await encoded.arrayBuffer();
  const headers = new Headers({ "content-type": encoded.headers.get("content-type")! });
  if (contentLength) headers.set("content-length", contentLength(body.byteLength));

  const request = new Request("https://ibgram.test/", { method: "POST", headers, body });
  const read = vi.spyOn(request, "formData");
  const response = await POST(request as NextRequest, { params: Promise.resolve({ sessionId: "sess-1" }) });
  return { status: response.status, json: await response.json(), read: read.mock.calls.length > 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a file too big for the class chat", () => {
  it("is refused on what the request says its size is, without reading it", async () => {
    expect(await send(2 * LIMIT, String)).toEqual({
      status: 413,
      json: { error: "Files must be under 1 MB." },
      read: false,
    });
  });

  it("is refused with the same words when the header is missing or lies", async () => {
    const early = await send(2 * LIMIT, String);
    for (const header of [undefined, () => "10", () => "nonsense"]) {
      expect(await send(2 * LIMIT, header)).toEqual({ ...early, read: true });
    }
  });
});

describe("a file at the limit", () => {
  it("is not refused for the caption and the boundaries sent around it", async () => {
    const answer = await send(LIMIT, (real) => {
      expect(real).toBeGreaterThan(LIMIT);
      return String(real);
    });
    expect(answer).toMatchObject({ status: 404, read: true });
  });
});
