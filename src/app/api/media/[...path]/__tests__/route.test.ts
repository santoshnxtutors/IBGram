// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PARTICIPANT_UPLOAD_ROOTS, PRIVATE_UPLOAD_ROOTS, documentHrefOf } from "@/lib/uploads-privacy";

/**
 * /api/media for chat files, homework and SVGs, and the static door beside it.
 *
 *   1. **Chat files and homework belong to their people.** They were served to
 *      anyone holding the URL, cached as public for a year, and still served
 *      after unsend or erasure. Now: the chat's or the class's people
 *      only; the same 404 for everybody else; never in a shared cache.
 *   2. **Not through the static server either.** The bytes sit in
 *      public/uploads, so /uploads/chat/... skipped the check, and Next typed
 *      the file by its extension: a stored .shtml ran as a page on our origin.
 *   3. **An SVG downloads, sandboxed.** It can carry script; `<img>` ignores both
 *      headers, so embedding still works.
 */

type Where = Record<string, unknown>;

const h = vi.hoisted(() => ({ viewer: null as null | { id: string } }));
const db = vi.hoisted(() => ({
  conversation: { findFirst: vi.fn() },
  threadParticipant: { findFirst: vi.fn() },
  teachingSession: { findFirst: vi.fn() },
  homework: { findFirst: vi.fn() },
  staffMember: { findUnique: vi.fn() },
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.viewer }));
vi.mock("@/lib/db", () => ({ prisma: db }));

const { GET } = await import("../route");
const { proxy } = await import("@/proxy");

const STUDENT = "u-student";
const TUTOR = "u-tutor";
let publicDir = "";

function put(key: string, body: string) {
  const file = path.join(publicDir, ...key.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** Responses whose bodies a test did not read: each holds its file open until cancelled, as a client that leaves does. */
const responses: Response[] = [];

const get = async (key: string, headers?: Record<string, string>) => {
  const res = await GET(new NextRequest(`http://localhost/api/media/${key}`, { headers }), {
    params: Promise.resolve({ path: key.split("/") }),
  });
  responses.push(res);
  return res;
};

afterEach(async () => {
  for (const res of responses.splice(0)) if (!res.bodyUsed) await res.body?.cancel().catch(() => {});
});

beforeAll(() => {
  publicDir = mkdtempSync(path.join(os.tmpdir(), "media-public-"));
  vi.stubEnv("UPLOAD_DIR", publicDir);
  vi.stubEnv("UPLOAD_PRIVATE_DIR", path.join(publicDir, "..", `${path.basename(publicDir)}-private`));
  put("chat/c-1/1-a-photo.png", "png");
  put("chat/c-1/1-a-note.weba", "0123456789");
  put("homework/in/hw-1/u-student/1-a-answer.pdf", "pdf");
  put("tutor-applications/resumes/1-a-cv.pdf", "cv");
  put("general/1-a-logo.svg", "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
});

afterAll(() => {
  vi.unstubAllEnvs();
  // Retried: on Windows a cancelled read stream lets go of its file a moment after the test ends.
  try {
    rmSync(publicDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // A temp folder the OS still holds is not a test failure.
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  h.viewer = null;
  db.conversation.findFirst.mockImplementation(async ({ where }: { where: Where }) => {
    const sides = where.OR as Array<{ studentId?: string; tutorId?: string }>;
    const inIt = sides.some((side) => side.studentId === STUDENT || side.tutorId === TUTOR);
    return where.id === "c-1" && inIt ? { id: "c-1" } : null;
  });
  db.threadParticipant.findFirst.mockResolvedValue(null);
  db.homework.findFirst.mockImplementation(async ({ where }: { where: Where }) =>
    where.id === "hw-1" && (where.tutor as { userId: string }).userId === TUTOR ? { id: "hw-1" } : null,
  );
  db.staffMember.findUnique.mockResolvedValue(null);
});

describe("a chat file", () => {
  it("is served to the people in the chat, privately, and to nobody else", async () => {
    expect((await get("chat/c-1/1-a-photo.png")).status, "signed out").toBe(404);

    h.viewer = { id: "u-stranger" };
    expect((await get("chat/c-1/1-a-photo.png")).status, "a stranger with the URL").toBe(404);

    h.viewer = { id: STUDENT };
    const mine = await get("chat/c-1/1-a-photo.png");
    expect(mine.status).toBe(200);
    expect(mine.headers.get("Cache-Control")).toContain("no-store");
  });

  it("is not served to staff who are not in the chat", async () => {
    // This route sees the site session, which a staff password opens with no emailed code.
    db.staffMember.findUnique.mockResolvedValue({ status: "active", offboardedAt: null });
    h.viewer = { id: "u-staff" };
    expect((await get("chat/c-1/1-a-photo.png")).status).toBe(404);
    expect((await get("homework/in/hw-1/u-student/1-a-answer.pdf")).status).toBe(404);
  });
});

describe("a homework hand-in", () => {
  it("is served to the student who handed it in and to the class's tutor", async () => {
    const key = "homework/in/hw-1/u-student/1-a-answer.pdf";

    h.viewer = { id: "u-other-student" };
    expect((await get(key)).status).toBe(404);

    h.viewer = { id: STUDENT };
    expect((await get(key)).status).toBe(200);

    h.viewer = { id: TUTOR };
    expect((await get(key)).status).toBe(200);
  });
});

describe("an application document", () => {
  it("is never served here, even to staff signed in to the site", async () => {
    /**
     * A staff password alone — no emailed code, no capability, no view log —
     * opened CVs here through the site session. Staff read them only through
     * the console's document route, and every caller is sent there alike, so
     * the answer says nothing about whether the file exists.
     */
    db.staffMember.findUnique.mockResolvedValue({ status: "active", offboardedAt: null });
    for (const viewer of [{ id: "u-staff" }, null]) {
      h.viewer = viewer;
      const res = await get("tutor-applications/resumes/1-a-cv.pdf");
      expect(res.status).toBe(307);
      expect(res.headers.get("Location")).toBe("/admin/api/documents/tutor-applications/resumes/1-a-cv.pdf");
      expect(await res.text()).toBe("");
    }
  });

  it("is linked from the console through the document route, whichever era stored the link", () => {
    expect(documentHrefOf("/uploads/job-applications/resumes/1-a-cv.pdf")).toBe(
      "/admin/api/documents/job-applications/resumes/1-a-cv.pdf",
    );
    expect(documentHrefOf("/api/media/tutor-applications/photos/1-a-me.jpg")).toBe(
      "/admin/api/documents/tutor-applications/photos/1-a-me.jpg",
    );
    expect(documentHrefOf("/admin/api/documents/job-applications/resumes/x.pdf")).toBe(
      "/admin/api/documents/job-applications/resumes/x.pdf",
    );
    // Not a private document: left alone.
    expect(documentHrefOf("https://res.cloudinary.com/demo/image/upload/x.jpg")).toBe(
      "https://res.cloudinary.com/demo/image/upload/x.jpg",
    );
    // Unreadable: no link rather than a guessed one.
    expect(documentHrefOf("/uploads/tutor-applications/../../etc/passwd")).toBeNull();
  });
});

describe("a large file", () => {
  it("answers a byte range, so a voice note can seek without fetching it all again", async () => {
    h.viewer = { id: STUDENT };

    const part = await get("chat/c-1/1-a-note.weba", { range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(part.headers.get("Content-Length")).toBe("4");
    expect(await part.text()).toBe("2345");

    const whole = await get("chat/c-1/1-a-note.weba");
    expect(whole.status).toBe(200);
    expect(whole.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await whole.text()).toBe("0123456789");

    expect((await get("chat/c-1/1-a-note.weba", { range: "bytes=50-60" })).status).toBe(416);
  });
});

describe("an SVG", () => {
  it("downloads, sandboxed, while a photo does not", async () => {
    const svg = await get("general/1-a-logo.svg");
    expect(svg.headers.get("Content-Disposition")).toBe("attachment");
    expect(svg.headers.get("Content-Security-Policy")).toBe("sandbox");

    h.viewer = { id: STUDENT };
    const photo = await get("chat/c-1/1-a-photo.png");
    expect(photo.headers.get("Content-Disposition")).toBeNull();
  });
});

describe("the static door", () => {
  it("sends chat files, homework and page types through the handler, and leaves public images alone", () => {
    const rewritten = (url: string) => proxy(new NextRequest(url)).headers.get("x-middleware-rewrite");

    expect(rewritten("http://localhost/uploads/chat/c-1/1-a-page.shtml")).toBe(
      "http://localhost/api/media/chat/c-1/1-a-page.shtml",
    );
    expect(rewritten("http://localhost/uploads/homework/set/s-1/1-a-sheet.pdf")).toBe(
      "http://localhost/api/media/homework/set/s-1/1-a-sheet.pdf",
    );
    // A page type in a public folder, stored before uploads refused it, gets the handler's download too.
    expect(rewritten("http://localhost/uploads/general/1-a-logo.svg")).toBe(
      "http://localhost/api/media/general/1-a-logo.svg",
    );
    expect(rewritten("http://localhost/uploads/blog/hero.webp")).toBeNull();
  });

  it("keeps the proxy's inlined lists equal to the ones the handler uses", () => {
    const source = readFileSync(path.join(process.cwd(), "src", "proxy.ts"), "utf8");
    const inlined = (name: string) => JSON.parse(source.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))?.[1] ?? "null");

    expect(inlined("PRIVATE_UPLOAD_ROOTS")).toEqual([...PRIVATE_UPLOAD_ROOTS]);
    expect(inlined("PARTICIPANT_UPLOAD_ROOTS")).toEqual([...PARTICIPANT_UPLOAD_ROOTS]);
  });
});

describe("a smuggled path segment", () => {
  it.each([
    ["chat/c-1/..%2F..%2Ftutor-applications%2Fresumes%2F1-a-cv.pdf"],
    ["chat?/../tutor-applications/resumes/1-a-cv.pdf"],
    ["chat#/../tutor-applications/resumes/1-a-cv.pdf"],
    ["chat/c-1/a\\..\\b"],
    ["chat/c-1/a\u0000b"],
    [".."],
    ["."],
    [""],
  ])("is a 404 before any check runs: %s", async (raw) => {
    // Next decodes each segment once, so an encoded slash arrives inside ONE segment.
    const segments = raw.split("/").flatMap((s) => (s.includes("%2F") ? [decodeURIComponent(s)] : [s]));
    h.viewer = { id: STUDENT };
    const res = await GET(new NextRequest("http://localhost/api/media/x"), { params: Promise.resolve({ path: segments }) });
    responses.push(res);
    expect(res.status).toBe(404);
    expect(db.conversation.findFirst).not.toHaveBeenCalled();
  });
});
