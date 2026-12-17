// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pictures and PDF pages for the class board, uploaded once over HTTP because
 * the data frames strokes travel in hold 14,000 bytes. These pin who may
 * upload, what is taken, how much, and that it lands in the private folder
 * /api/media checks the viewer for, never in public/uploads, which anybody
 * can read.
 */

const db = vi.hoisted(() => ({
  user: null as { id: string } | null,
  seat: null as { userId: string; role: string; invisible: boolean; removed: boolean } | null,
  room: null as { id: string; sessionId: string; status?: string } | null,
}));

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => db.user) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: async () => db.seat },
    studioRoom: {
      findUnique: async ({ where }: { where: { sessionId: string } }) =>
        db.room?.sessionId === where.sessionId ? db.room : null,
    },
  },
}));

const { POST } = await import("../board-file/route");

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
const WEBP = [...Buffer.from("RIFF"), 9, 0, 0, 0, ...Buffer.from("WEBPVP8 "), 1, 2, 3];
const MB = 1024 * 1024;

/** A PNG of `size` bytes. */
const png = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
};

let dir = "";
const board = () => path.join(dir, "private", "studio-board", "session-1");

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "board-file-"));
  vi.stubEnv("UPLOAD_DIR", path.join(dir, "public"));
  vi.stubEnv("UPLOAD_PRIVATE_DIR", path.join(dir, "private"));
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const sit = (role: string, rest: object = {}) => {
  db.user = { id: `${role}-1` };
  db.seat = { userId: `${role}-1`, role, invisible: false, removed: false, ...rest };
};

beforeEach(() => {
  rmSync(path.join(dir, "private"), { recursive: true, force: true });
  db.room = { id: "room-1", sessionId: "session-1" };
  sit("tutor");
});

type Sent = { bytes?: number[] | Uint8Array; type?: string; id?: string; length?: (real: number) => string };

/** The route's answer, and whether it read the body to give it. */
async function upload({ bytes = PNG, type = "image/png", id, length = String }: Sent = {}) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "page.png", { type }));
  if (id !== undefined) form.set("id", id);
  // Encoded by a real request, so the envelope is the size a browser's is.
  const encoded = new Request("http://localhost/", { method: "POST", body: form });
  const body = await encoded.arrayBuffer();
  const headers = new Headers({ "content-type": encoded.headers.get("content-type")! });
  const declared = length(body.byteLength);
  if (declared) headers.set("content-length", declared);

  const request = new Request("http://localhost/studio/session-1/board-file/", { method: "POST", headers, body });
  const read = vi.spyOn(request, "formData");
  const response = await POST(request as NextRequest, { params: Promise.resolve({ sessionId: "session-1" }) });
  const src = response.ok ? ((await response.json()) as { src: string }).src : null;
  return { status: response.status, src, read: read.mock.calls.length > 0 };
}

const stored = (src: string) => readFileSync(path.join(dir, "private", ...src.replace("/api/media/", "").split("/")));

describe("a picture from the tutor", () => {
  it("is kept in the class's private folder, and answered with the address /api/media serves it at", async () => {
    const { status, src } = await upload({ id: "file-abc12345" });

    expect(status).toBe(200);
    expect(src).toMatch(/^\/api\/media\/studio-board\/session-1\/[a-z0-9]+-[0-9a-f]{8}-file-abc12345\.png$/);
    expect([...stored(src!)]).toEqual(PNG);
    // Not where the static server would hand it to anybody.
    expect(existsSync(path.join(dir, "public", "studio-board"))).toBe(false);
  });

  it("is named for what its bytes are, whatever the browser called it", async () => {
    expect((await upload({ bytes: JPEG, type: "image/png" })).src).toMatch(/-image\.jpg$/);
    expect((await upload({ bytes: WEBP, type: "" })).src).toMatch(/-image\.webp$/);
  });

  it("keeps the extension on the longest id Excalidraw may give", async () => {
    const { src } = await upload({ bytes: WEBP, type: "image/webp", id: "a".repeat(80) });
    expect(src).toMatch(/-a{64}\.webp$/);
  });

  it("is taken up to a full 10 MB, the board's own limit, now the proxy passes on 26 MB of a body", async () => {
    expect((await upload({ bytes: png(10 * MB) })).status).toBe(200);
  });
});

describe("what is refused", () => {
  it("gives everybody but the visible tutor the answer a class that is not there gets, unread", async () => {
    const answers: { status: number; read: boolean }[] = [];
    const ask = async () => {
      const { status, read } = await upload();
      answers.push({ status, read });
    };

    sit("student");
    await ask();
    sit("parent");
    await ask();
    sit("staff", { invisible: true });
    await ask();
    // Removed by ops.
    sit("tutor", { removed: true });
    await ask();
    db.seat = null;
    await ask();
    db.user = null;
    await ask();
    db.room = null;
    await ask();

    expect(answers).toEqual(Array(7).fill({ status: 404, read: false }));
    expect(existsSync(board())).toBe(false);
  });

  it("takes nothing that is not a JPEG, PNG or WebP, whatever it says it is", async () => {
    const svg = [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')];
    for (const [bytes, type] of [
      [svg, "image/svg+xml"],
      [svg, "image/png"],
      [[...Buffer.from("GIF89a"), 1, 2, 3], "image/gif"],
      [[...Buffer.from("RIFF"), 9, 0, 0, 0, ...Buffer.from("WAVEfmt ")], "image/webp"],
      [[0xff, 0xd8], "image/jpeg"],
      [[], "image/png"],
    ] as const) {
      expect((await upload({ bytes: [...bytes], type })).status, `${type} ${bytes.length}`).toBe(415);
    }
    expect(existsSync(board())).toBe(false);
  });

  it("refuses more than that, unread when the request says it is too big", async () => {
    expect(await upload({ bytes: png(10 * MB + 64 * 1024 + 1) })).toEqual({ status: 413, src: null, read: false });
    // A byte over, inside the envelope's allowance, or a header that is missing
    // or lies: caught on the file's own size.
    expect(await upload({ bytes: png(10 * MB + 1) })).toEqual({ status: 413, src: null, read: true });
    for (const length of [() => "", () => "10"]) {
      expect(await upload({ bytes: png(10 * MB + 1), length })).toEqual({ status: 413, src: null, read: true });
    }
    expect(existsSync(board())).toBe(false);
  });

  it("keeps nothing for a class that has ended, unread: nobody would see it and nothing would save it", async () => {
    db.room = { id: "room-1", sessionId: "session-1", status: "ended" };
    expect(await upload()).toEqual({ status: 409, src: null, read: false });
    expect(existsSync(board())).toBe(false);

    // Still under way, however late it runs: the class still sees what goes on the board.
    db.room = { id: "room-1", sessionId: "session-1", status: "live" };
    expect((await upload()).status).toBe(200);
  });

  it("holds 300 pictures for one class, and no more", async () => {
    mkdirSync(board(), { recursive: true });
    for (let n = 0; n < 299; n += 1) writeFileSync(path.join(board(), `old-${n}.png`), "");
    expect((await upload()).status).toBe(200);
    expect(await upload()).toEqual({ status: 429, src: null, read: false });
  });

  it("takes only an id in the shape Excalidraw gives one, and a file", async () => {
    for (const id of ["", "short", "has/slash1", "dots..dots", "a".repeat(81), "spaces in it"]) {
      expect((await upload({ id })).status, id).toBe(400);
    }

    const request = new Request("http://localhost/studio/session-1/board-file/", {
      method: "POST",
      body: (() => {
        const form = new FormData();
        form.set("file", "not a file");
        return form;
      })(),
    });
    expect((await POST(request as NextRequest, { params: Promise.resolve({ sessionId: "session-1" }) })).status).toBe(400);
    expect(existsSync(board())).toBe(false);
  });
});
