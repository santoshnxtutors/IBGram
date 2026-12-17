import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardElement } from "@/lib/studio/board";
import { MAX_BOARD_FILE_BYTES } from "@/lib/studio/board-files";

import { BOARD_FULL, type BoardFile, CLASS_ENDED, TOO_BIG, UPLOAD_FAILED, WRONG_TYPE, useBoardFiles } from "../useBoardFiles";

/**
 * Pictures on the board, up from the tutor's screen and down to everybody's.
 *
 * `fetch` is a stand-in that answers only when told to, so what is on its way
 * at any moment can be counted.
 */

const SESSION = "session-1";
const stored = (name: string) => `/api/media/studio-board/${SESSION}/${name}`;

/** Excalidraw's file ids are 40 hex characters. */
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const D = "d".repeat(40);

let made = 0;
/** An image element, as Excalidraw makes one. */
const picture = (fileId: string, extra: Record<string, unknown> = {}): BoardElement => ({
  id: `element-${++made}`,
  version: 1,
  versionNonce: 1,
  type: "image",
  fileId,
  status: "pending",
  ...extra,
});
const at = (fileId: string, name: string, extra: Record<string, unknown> = {}) =>
  picture(fileId, { status: "saved", customData: { src: stored(name) }, ...extra });

/** A picture as Excalidraw holds a pasted one. */
const pasted = (id: string, mimeType = "image/png", body = "hello"): BoardFile => ({
  id,
  mimeType,
  dataURL: `data:${mimeType};base64,${btoa(body)}`,
  created: 1,
});

type Call = { url: string; init: RequestInit; answer: (response: object) => void; fail: (error: unknown) => void };
let calls: Call[];

const answered = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const refused = (status: number) => ({ ok: false, status, json: async () => ({}) });
const image = (type = "image/png", body = "png-bytes") => ({ ok: true, status: 200, blob: async () => new Blob([body], { type }) });
const form = (call: Call | undefined) => call?.init.body as FormData;

/** Let promise chains and jsdom's FileReader, which reads on `setImmediate`, run. */
async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((go) => setImmediate(go));
}

/** Move the clock on, then let whatever that started run. */
async function wait(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

const callTo = (url: string) => calls.find((call) => call.url === url)!;

function mount() {
  const onUploaded = vi.fn();
  const onError = vi.fn();
  const held: Record<string, BoardFile> = {};
  const api = {
    getFiles: () => held,
    addFiles: vi.fn((files: BoardFile[]) => {
      for (const file of files) held[file.id] = file;
    }),
  };
  const hook = renderHook(() => useBoardFiles({ api, sessionId: SESSION, onUploaded, onError }));
  return { files: hook.result.current, onUploaded, onError, api, held, unmount: hook.unmount };
}

beforeEach(() => {
  // Not setImmediate: jsdom's FileReader reads on it.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string, init: RequestInit = {}) =>
        new Promise((answer, fail) => {
          calls.push({ url, init, answer, fail });
          init.signal?.addEventListener("abort", () => fail(new DOMException("The board went.", "AbortError")));
        }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sending the tutor's pictures", () => {
  it("sends each picture with no src once, two at a time, and says where each went", async () => {
    const s = mount();
    const elements = [
      picture(A),
      picture(A), // a copy of the same picture
      picture(B),
      picture(C),
      at(D, "d.png"), // already stored
      picture("e".repeat(40), { isDeleted: true }),
      { id: "line", version: 1, versionNonce: 1, type: "freedraw" },
      picture("f".repeat(40)), // its file never reached this screen
    ];
    const files = { [A]: pasted(A), [B]: pasted(B, "image/jpeg"), [C]: pasted(C, "image/webp"), ["e".repeat(40)]: pasted("e") };

    s.files.upload(elements, files);
    s.files.upload(elements, files); // the board changed again while they were on their way
    await settle();

    expect(calls.map(({ url, init }) => [url, init.method])).toEqual([
      [`/studio/${SESSION}/board-file/`, "POST"],
      [`/studio/${SESSION}/board-file/`, "POST"],
    ]);
    expect(form(calls[0]).get("id")).toBe(A);
    const sent = form(calls[0]).get("file") as File;
    expect([sent.name, sent.type, sent.size]).toEqual([`${A}.png`, "image/png", "hello".length]);
    expect((form(calls[1]).get("file") as File).name).toBe(`${B}.jpeg`);

    calls[0]!.answer(answered({ src: stored("a.png") }));
    await settle();
    expect(s.onUploaded).toHaveBeenCalledWith(A, stored("a.png"));
    // A slot came free, and the third went.
    expect(calls).toHaveLength(3);
    expect((form(calls[2]).get("file") as File).name).toBe(`${C}.webp`);

    calls[1]!.answer(answered({ src: stored("b.jpeg") }));
    calls[2]!.answer(answered({ src: stored("c.webp") }));
    await settle();
    expect(s.onUploaded.mock.calls).toEqual([
      [A, stored("a.png")],
      [B, stored("b.jpeg")],
      [C, stored("c.webp")],
    ]);
    expect(calls).toHaveLength(3);
    expect(s.onError).not.toHaveBeenCalled();
  });

  it("says where a picture already stored is when it turns up again without a src, without sending it again", async () => {
    const s = mount();
    s.files.upload([picture(A)], { [A]: pasted(A) });
    await settle();
    calls[0]!.answer(answered({ src: stored("a.png") }));
    await settle();

    // Pasted a second time, or brought back by Undo from before it was stamped.
    s.files.upload([at(A, "a.png"), picture(A)], { [A]: pasted(A) });

    expect(s.onUploaded.mock.calls).toEqual([
      [A, stored("a.png")],
      [A, stored("a.png")],
    ]);
    expect(calls).toHaveLength(1);
  });

  it("tells the tutor when one fails, sends it again ten seconds on, and at once on retry", async () => {
    const s = mount();
    const elements = [picture(A)];
    const files = { [A]: pasted(A) };

    s.files.upload(elements, files);
    await settle();
    calls[0]!.answer(refused(500));
    await settle();
    expect(s.onError).toHaveBeenCalledWith(UPLOAD_FAILED);
    expect(s.onUploaded).not.toHaveBeenCalled();

    s.files.upload(elements, files);
    await settle();
    expect(calls).toHaveLength(1);

    vi.advanceTimersByTime(10_000);
    s.files.upload(elements, files);
    await settle();
    expect(calls).toHaveLength(2);
    calls[1]!.fail(new TypeError("Failed to fetch"));
    await settle();
    expect(s.onError).toHaveBeenLastCalledWith(UPLOAD_FAILED);
    expect(s.onError).toHaveBeenCalledTimes(2);

    s.files.retry();
    await settle();
    expect(calls).toHaveLength(3);
    calls[2]!.answer(answered({ src: stored("a.png") }));
    await settle();
    expect(s.onUploaded).toHaveBeenCalledWith(A, stored("a.png"));
  });

  it("does not take a stored address it would not fetch", async () => {
    const s = mount();
    s.files.upload([picture(A)], { [A]: pasted(A) });
    await settle();
    calls[0]!.answer(answered({ src: "https://evil.example/a.png" }));
    await settle();

    expect(s.onError).toHaveBeenCalledWith(UPLOAD_FAILED);
    expect(s.onUploaded).not.toHaveBeenCalled();
  });

  it("says why a picture is refused for good, once, and never sends it again", async () => {
    const s = mount();
    const svg = "1".repeat(40);
    const elements = [picture(svg), picture(A), picture(B), picture(C)];
    const files = { [svg]: pasted(svg, "image/svg+xml", "<svg/>"), [A]: pasted(A), [B]: pasted(B), [C]: pasted(C) };

    s.files.upload(elements, files);
    await settle();
    // The SVG never leaves this screen.
    expect(calls.map((call) => form(call).get("id"))).toEqual([A, B]);
    calls[0]!.answer(refused(429));
    calls[1]!.answer(refused(413));
    await settle();
    // The class ended while it waited for a slot.
    calls[2]!.answer(refused(409));
    await settle();

    expect(s.onError.mock.calls).toEqual([[WRONG_TYPE], [BOARD_FULL], [TOO_BIG], [CLASS_ENDED]]);
    vi.advanceTimersByTime(60_000);
    s.files.upload(elements, files);
    s.files.retry();
    await settle();
    expect(calls).toHaveLength(3);
    expect(s.onError).toHaveBeenCalledTimes(4);
  });

  it("stores again for this class a picture a template or a paste brought from another class", async () => {
    const s = mount();
    const elsewhere = { status: "saved", customData: { src: "/api/media/studio-board/other-class/a.png" } };

    s.files.upload([picture(A, elsewhere), at(B, "b.png")], { [A]: pasted(A), [B]: pasted(B) });
    await settle();

    // Only the one from elsewhere, and to this class.
    expect(calls.map(({ url }) => url)).toEqual([`/studio/${SESSION}/board-file/`]);
    expect(form(calls[0]).get("id")).toBe(A);
    calls[0]!.answer(answered({ src: stored("a.png") }));
    await settle();
    expect(s.onUploaded.mock.calls).toEqual([[A, stored("a.png")]]);
  });

  it("gives up on an upload that stalls, tells the tutor, and lets the next one have its slot", async () => {
    const s = mount();
    s.files.upload([picture(A), picture(B), picture(C)], { [A]: pasted(A), [B]: pasted(B), [C]: pasted(C) });
    await settle();
    expect(calls).toHaveLength(2);

    // Half a minute: five bytes take no time at 40 KB a second.
    await wait(29_999);
    expect(s.onError).not.toHaveBeenCalled();
    await wait(1);
    expect(s.onError).toHaveBeenCalledWith(UPLOAD_FAILED);
    expect(calls[0]!.init.signal?.aborted).toBe(true);
    expect(form(calls[2]).get("id")).toBe(C);
  });
});

describe("a PDF page", () => {
  it("is stored, and put on this screen without being fetched back", async () => {
    const s = mount();
    const going = s.files.uploadBlob(new Blob(["jpeg-bytes"], { type: "image/jpeg" }), "page-0001-abcdef");
    await settle();
    expect(form(calls[0]).get("id")).toBe("page-0001-abcdef");
    calls[0]!.answer(answered({ src: stored("p.jpeg") }));

    await expect(going).resolves.toBe(stored("p.jpeg"));
    expect(s.api.addFiles).toHaveBeenCalledWith([
      {
        id: "page-0001-abcdef",
        mimeType: "image/jpeg",
        dataURL: `data:image/jpeg;base64,${btoa("jpeg-bytes")}`,
        created: expect.any(Number),
      },
    ]);
  });

  it("is refused, with the tutor's sentence, when the route would refuse it", async () => {
    const s = mount();
    const big = new Blob([new Uint8Array(MAX_BOARD_FILE_BYTES + 1)], { type: "image/jpeg" });

    await expect(s.files.uploadBlob(big, "page-0002-abcdef")).rejects.toThrow(TOO_BIG);
    await expect(s.files.uploadBlob(new Blob(["x"], { type: "image/gif" }), "page-0003-abcdef")).rejects.toThrow(WRONG_TYPE);
    expect(calls).toHaveLength(0);

    const going = s.files.uploadBlob(new Blob(["x"], { type: "image/png" }), "page-0004-abcdef");
    await settle();
    calls[0]!.fail(new TypeError("Failed to fetch"));
    await expect(going).rejects.toThrow(UPLOAD_FAILED);
    expect(s.api.addFiles).not.toHaveBeenCalled();
  });

  it("waits for a slot behind two pictures already going up", async () => {
    const s = mount();
    s.files.upload([picture(A), picture(B)], { [A]: pasted(A), [B]: pasted(B) });
    const going = s.files.uploadBlob(new Blob(["x"], { type: "image/jpeg" }), "page-0005-abcdef");
    await settle();
    expect(calls).toHaveLength(2);

    calls[0]!.answer(answered({ src: stored("a.png") }));
    await settle();
    expect(form(calls[2]).get("id")).toBe("page-0005-abcdef");
    calls[2]!.answer(answered({ src: stored("p.jpeg") }));
    await expect(going).resolves.toBe(stored("p.jpeg"));
  });
});

describe("fetching the pictures a screen does not hold", () => {
  it("fetches each one once, with this screen's cookies, into Excalidraw", async () => {
    const s = mount();
    s.held[B] = pasted(B);
    const elements = [at(A, "a.png"), at(A, "a.png"), at(B, "b.png")];

    s.files.fetchMissing(elements);
    s.files.fetchMissing(elements);

    expect(calls.map(({ url, init }) => [url, init.credentials])).toEqual([[stored("a.png"), "same-origin"]]);
    calls[0]!.answer(image("image/png", "png-bytes"));
    await settle();
    expect(s.api.addFiles).toHaveBeenCalledWith([
      { id: A, mimeType: "image/png", dataURL: `data:image/png;base64,${btoa("png-bytes")}`, created: expect.any(Number) },
    ]);

    s.files.fetchMissing(elements);
    expect(calls).toHaveLength(1);
  });

  it("never fetches anything but a stored board file", () => {
    const s = mount();

    s.files.fetchMissing([
      picture(A, { customData: { src: "https://evil.example/a.png" } }),
      picture(B, { customData: { src: "/api/media/chat/s1/b.png" } }),
      picture(C, { customData: { src: "/api/media/studio-board/s1/../../chat/c.png" } }),
      picture(D), // not stamped yet
      at("e".repeat(40), "e.png", { isDeleted: true }),
      { id: "box", version: 1, versionNonce: 1, type: "rectangle", fileId: "f".repeat(40), customData: { src: stored("f.png") } },
    ]);

    expect(calls).toHaveLength(0);
  });

  it("tries again after 1, 2 and 4 seconds, then gives the picture up for half a minute", async () => {
    const s = mount();
    const elements = [at(A, "a.png")];

    s.files.fetchMissing(elements);
    calls[0]!.fail(new TypeError("Failed to fetch"));
    await settle();
    await wait(999);
    expect(calls).toHaveLength(1);
    await wait(1);
    expect(calls).toHaveLength(2);

    calls[1]!.answer(refused(502));
    await settle();
    await wait(2_000);
    expect(calls).toHaveLength(3);

    // Not a picture: a login page, say.
    calls[2]!.answer(image("text/html", "<html>"));
    await settle();
    await wait(4_000);
    expect(calls).toHaveLength(4);

    calls[3]!.fail(new TypeError("Failed to fetch"));
    await settle();
    await wait(29_999);
    s.files.fetchMissing(elements);
    expect(calls).toHaveLength(4);
    expect(s.api.addFiles).not.toHaveBeenCalled();

    // The page is told again after the connection came back: it gets another go.
    await wait(1);
    s.files.fetchMissing(elements);
    expect(calls).toHaveLength(5);
    calls[4]!.answer(image());
    await settle();
    expect(s.api.addFiles).toHaveBeenCalledTimes(1);
  });

  it("tries a picture given up on at once when this screen comes back online", async () => {
    const s = mount();
    const elements = [at(A, "a.png")];
    s.files.fetchMissing(elements);
    for (let attempt = 0; attempt < 4; attempt++) {
      calls[attempt]!.fail(new TypeError("Failed to fetch"));
      await settle();
      await wait(2 ** attempt * 1_000);
    }
    s.files.fetchMissing(elements);
    expect(calls).toHaveLength(4);

    window.dispatchEvent(new Event("online"));
    s.files.fetchMissing(elements);
    expect(calls).toHaveLength(5);
  });

  it("fetches the class's own address for a picture it gave up on at another class's", async () => {
    const s = mount();
    const elsewhere = "/api/media/studio-board/other-class/a.png";
    s.files.fetchMissing([picture(A, { status: "saved", customData: { src: elsewhere } })]);
    // This class's student is refused another class's picture.
    for (let attempt = 0; attempt < 4; attempt++) {
      calls[attempt]!.answer(refused(404));
      await settle();
      await wait(2 ** attempt * 1_000);
    }
    expect(calls.map(({ url }) => url)).toEqual(Array(4).fill(elsewhere));

    // The tutor's screen stored it here and stamped the new address, on the same file.
    s.files.fetchMissing([at(A, "a.png")]);
    expect(calls[4]?.url).toBe(stored("a.png"));
    calls[4]!.answer(image());
    await settle();
    expect(s.held[A]?.mimeType).toBe("image/png");
  });

  it("tries again a fetch that stalls", async () => {
    const s = mount();
    s.files.fetchMissing([at(A, "a.png")]);
    await wait(120_000);
    expect(calls[0]!.init.signal?.aborted).toBe(true);
    await wait(1_000);
    expect(calls).toHaveLength(2);
  });

  it("takes the picture from a later try", async () => {
    const s = mount();

    s.files.fetchMissing([at(A, "a.png")]);
    calls[0]!.answer(refused(503));
    await settle();
    await wait(1_000);
    calls[1]!.answer(image());
    await settle();

    expect(s.api.addFiles).toHaveBeenCalledTimes(1);
    expect(s.held[A]?.mimeType).toBe("image/png");
  });
});

describe("when the board goes", () => {
  it("stops every request and every wait, and calls nobody back", async () => {
    const s = mount();
    s.files.upload([picture(A)], { [A]: pasted(A) });
    s.files.fetchMissing([at(B, "b.png"), at(C, "c.png")]);
    await settle();
    const [up, down, waiting] = [callTo(`/studio/${SESSION}/board-file/`), callTo(stored("b.png")), callTo(stored("c.png"))];
    waiting.fail(new TypeError("Failed to fetch"));
    await settle();
    // The upload's and the fetch's time limits, and the wait before c.png's next try.
    expect(vi.getTimerCount()).toBe(3);

    s.unmount();
    await settle();

    expect(up.init.signal?.aborted).toBe(true);
    expect(down.init.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(calls).toHaveLength(3);
    expect(s.onUploaded).not.toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.api.addFiles).not.toHaveBeenCalled();
  });

  it("calls nobody back for an upload that lands just after", async () => {
    const s = mount();
    s.files.upload([picture(A)], { [A]: pasted(A) });
    await settle();
    const up = calls[0]!;
    // Answered, but read only after the board has gone.
    up.answer(answered({ src: stored("a.png") }));
    s.unmount();
    await settle();

    expect(s.onUploaded).not.toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
  });
});
