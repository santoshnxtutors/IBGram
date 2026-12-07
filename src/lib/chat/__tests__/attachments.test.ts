// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Which files the tutoring chat stores.
 *
 * A chat file on disk sits under public/uploads, and Next serves that folder
 * from www.ibgram.com, typed by extension. The old block-list stopped .html and
 * .svg but not .shtml, .xhtml or .svgz, each of which a browser runs as a page
 * with the viewer's session. So the rule is an allow-list now.
 */

const h = vi.hoisted(() => ({ writeUpload: vi.fn() }));

vi.mock("@/lib/db", () => {
  const prisma = { conversation: { findUnique: async () => null } };
  return { prisma, default: prisma };
});
vi.mock("@/lib/threads/dual-write", () => ({
  mirrorConversation: vi.fn(),
  mirrorMessage: vi.fn(),
  mirrorStatus: vi.fn(),
  threadsAreAuthoritative: async () => false,
  threadsTableReady: async () => false,
}));
vi.mock("@/lib/threads/reads", () => ({ getThreadForUser: vi.fn(), listThreadsForUser: vi.fn() }));
vi.mock("@/lib/studio/provision", () => ({ ensureStudioRoom: vi.fn() }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("@/lib/emails", () => ({ newMessageEmail: vi.fn() }));
vi.mock("@/lib/chat/presence", () => ({ markSeen: vi.fn(), presenceOf: vi.fn() }));
vi.mock("@/lib/media-url", () => ({ normaliseImageUrl: (u: string | null) => u }));
vi.mock("@/lib/uploads", () => ({ writeUpload: h.writeUpload, UploadTooLargeError: class extends Error {} }));

const { postAttachment } = await import("../service");

beforeEach(() => vi.clearAllMocks());

describe("postAttachment", () => {
  it("refuses the page types the block-list let through, before anything is stored", async () => {
    for (const name of ["a.shtml", "a.xhtml", "a.svgz"]) {
      const page = new File(["<script>alert(1)</script>"], name, { type: "application/octet-stream" });
      expect(await postAttachment("u-1", "c-1", page, ""), name).toEqual({ error: "That file type cannot be sent here." });
    }
    expect(h.writeUpload).not.toHaveBeenCalled();
  });

  it("lets a voice note through to the thread check", async () => {
    // NOT_FOUND is the next gate (no such thread here), so the type rule let it pass.
    for (const name of ["voice-note-1.weba", "voice-note-2.m4a"]) {
      const note = new File(["ogg"], name, { type: "audio/webm" });
      expect(await postAttachment("u-1", "c-1", note, ""), name).toEqual({ error: "NOT_FOUND" });
    }
  });
});
