"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";

import type { BoardElement } from "@/lib/studio/board";
import { BOARD_FILE_TYPES, MAX_BOARD_FILE_BYTES, isBoardFileId, isBoardFileSrc, isClassFileSrc } from "@/lib/studio/board-files";

/**
 * Pictures on the board, up and down.
 *
 * Up, from the tutor's screen: each picture once, over HTTP, two at a time,
 * because the tutor's voice shares that upload. The board then stamps where it
 * was stored on the element (`customData.src`), so what crosses the data
 * channel is a path, never a picture. Down, on every screen: each picture on
 * the page that this screen does not hold, fetched once from where it was
 * stored. That is every student's screen, and the tutor's own after a reload.
 *
 * Nothing per file is React state. Every change to the board passes through
 * here, and a render per picture per change would show.
 *
 * Wiring, in `Board.tsx`:
 *
 *   const files = useBoardFiles({ api, sessionId, onUploaded: stamp, onError: setNotice });
 *   // in onChange(elements, appState, excalidrawFiles):
 *   files.fetchMissing(elements);
 *   if (canDraw) files.upload(elements, excalidrawFiles);
 *   // importing a PDF, per page:
 *   const src = await files.uploadBlob(page.blob, crypto.randomUUID());
 */

/** A file as Excalidraw holds it. `onChange`'s third argument maps file ids to these. */
export type BoardFile = { id: string; mimeType: string; dataURL: string; created: number };

/** The two calls into Excalidraw's API this hook makes. */
export type FilesApi = {
  getFiles: () => Readonly<Record<string, BoardFile>>;
  addFiles: (files: BoardFile[]) => void;
};

export const UPLOAD_FAILED = "A picture could not be uploaded. It is still on your screen; try again.";
export const WRONG_TYPE = "Only JPEG, PNG and WebP pictures reach the class. This one is on your screen only.";
export const TOO_BIG = "That picture is over 10 MB, too big to send to the class. It is on your screen only.";
export const BOARD_FULL = "This class's board holds as many pictures as it can. New ones stay on your screen only.";
export const CLASS_ENDED = "The class has ended, so pictures no longer reach it.";

/** What the upload route's refusals mean. Sending the file again would be refused again. */
const REFUSALS: Record<number, string> = { 409: CLASS_ENDED, 413: TOO_BIG, 415: WRONG_TYPE, 429: BOARD_FULL };

/** Uploads on their way at once. */
const AT_ONCE = 2;

/** Tries at fetching a picture: the first, and three more after 1, 2 and 4 seconds. */
const FETCH_TRIES = 4;
const BACKOFF_MS = 1_000;

/** How long a failed upload waits before the board's next change sends it again. `retry` does not wait. */
const RETRY_AFTER_MS = 10_000;

/**
 * How long a picture given up on waits before the board's next change fetches
 * it again: a connection that dropped while a PDF came in must not leave its
 * pages grey for the rest of the lesson. Coming back online clears the wait.
 */
const FETCH_AGAIN_AFTER_MS = 30_000;

/**
 * How long one request may take before it counts as failed, so one that
 * stalls cannot hold an upload slot, or the tutor's next picture, for good.
 * An upload gets half a minute plus a floor of 40 KB a second: 10 MB is about
 * five minutes. ponytail: a fixed floor; XHR's upload progress could time out
 * a stall instead, if tutors on slower lines ever meet it.
 */
const uploadMs = (bytes: number) => 30_000 + Math.round(bytes / 40);
const DOWNLOAD_MS = 120_000;

/** Refused for good: sending it again would get the same answer. */
class Refusal extends Error {}

type Ledger = {
  /** File id to where it was stored. */
  stored: Map<string, string>;
  /** Uploads waiting for a slot or on their way. */
  sending: Set<string>;
  /** Uploads that failed, and when. */
  failed: Map<string, number>;
  refused: Set<string>;
  /**
   * Fetches on their way, and the ones given up on and when, by address, not
   * file: a picture stored again for this class keeps its file id, and the new
   * address must be fetched even though the old one was given up on.
   */
  fetching: Set<string>;
  lost: Map<string, number>;
  /** What `upload` was last handed, for `retry`. */
  last: { elements: readonly BoardElement[]; files: Readonly<Record<string, BoardFile>> } | null;
  /** Upload slots in use, and the uploads waiting for one. */
  busy: number;
  waiting: (() => void)[];
  /** Aborted when the board goes: every request, and every wait between tries. */
  life: AbortController;
};

const newLedger = (): Ledger => ({
  stored: new Map(),
  sending: new Set(),
  failed: new Map(),
  refused: new Set(),
  fetching: new Set(),
  lost: new Map(),
  last: null,
  busy: 0,
  waiting: [],
  life: new AbortController(),
});

type Options = {
  /** Excalidraw's API, once the canvas is up. Nothing is fetched before. */
  api: FilesApi | null;
  sessionId: string;
  /**
   * A picture is stored at `src`. Stamp it on every element with this file id
   * that has no src, or another class's (`isClassFileSrc` is false), on every
   * page, with `status: "saved"` and a new version, so it goes out to the
   * class and into the saved board. Called again for a picture already stored
   * that turns up unstamped (pasted twice, or brought back by Undo), from
   * inside `upload`. A screen that only shows pictures (a still) passes neither.
   */
  onUploaded?: (fileId: string, src: string) => void;
  /** A sentence for the tutor: a picture has not reached the class. */
  onError?: (message: string) => void;
};

export type BoardFiles = {
  /**
   * For the tutor's `onChange(elements, appState, files)`. Sends up every live
   * picture on the page not stored for this class (no `customData.src`, or
   * another class's) whose file this screen holds, once per file. A failed one
   * goes again at a later call, ten seconds on, or at once with `retry`.
   */
  upload: (elements: readonly BoardElement[], files: Readonly<Record<string, BoardFile>>) => void;
  /**
   * Store a drawn PDF page (any JPEG, PNG or WebP) as `fileId`, and add it to
   * this screen's files so the tutor's board shows it without fetching it
   * back. Resolves with its src. Rejects with one of the sentences above as the
   * message, or with an AbortError once the board has gone.
   */
  uploadBlob: (blob: Blob, fileId: string) => Promise<string>;
  /** For everybody's `onChange`. Fetches every live picture on the page this screen does not hold. */
  fetchMissing: (elements: readonly BoardElement[]) => void;
  /** Send every failed upload again now. */
  retry: () => void;
};

export function useBoardFiles({ api, sessionId, onUploaded, onError }: Options): BoardFiles {
  const ledger = useRef(newLedger());

  // In a ref, so the board can hand over inline arrows without every function here changing each render.
  const said = useRef({ onUploaded, onError });
  useEffect(() => {
    said.current = { onUploaded, onError };
  }, [onUploaded, onError]);

  useEffect(() => {
    const own = ledger.current;
    const back = () => own.lost.clear();
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("online", back);
      own.life.abort();
      // React mounts the same hook again after this in strict mode and on a hot reload.
      own.life = new AbortController();
    };
  }, []);

  const upload = useCallback(
    (elements: readonly BoardElement[], files: Readonly<Record<string, BoardFile>>) => {
      const own = ledger.current;
      own.last = { elements, files };
      const now = Date.now();
      for (const fileId of unstamped(elements, sessionId)) {
        const src = own.stored.get(fileId);
        if (src) {
          said.current.onUploaded?.(fileId, src);
          continue;
        }
        const file = files[fileId];
        const failedAt = own.failed.get(fileId);
        if (!file?.dataURL || own.sending.has(fileId) || own.refused.has(fileId)) continue;
        if (failedAt !== undefined && now - failedAt < RETRY_AFTER_MS) continue;
        own.failed.delete(fileId);
        own.sending.add(fileId);
        const { signal } = own.life;
        void put(own, sessionId, fileId, file, signal).then((outcome) => {
          if (signal.aborted || !outcome) return;
          if (typeof outcome === "string") said.current.onUploaded?.(fileId, outcome);
          else said.current.onError?.(outcome.message);
        });
      }
    },
    [sessionId],
  );

  const uploadBlob = useCallback(
    async (blob: Blob, fileId: string) => {
      const { signal } = ledger.current.life;
      const src = await send(ledger.current, sessionId, blob, fileId, signal);
      const dataURL = await dataUrlOf(blob);
      signal.throwIfAborted();
      api?.addFiles([{ id: fileId, mimeType: blob.type, dataURL, created: Date.now() }]);
      return src;
    },
    [api, sessionId],
  );

  const fetchMissing = useCallback(
    (elements: readonly BoardElement[]) => {
      if (!api) return;
      const own = ledger.current;
      const held = api.getFiles();
      const now = Date.now();
      for (const element of elements) {
        const { fileId } = element;
        const src = srcOf(element);
        if (element.type !== "image" || element.isDeleted || typeof fileId !== "string" || held[fileId]) continue;
        // Another class's address too: the tutor's screen needs those bytes to store the picture again here.
        if (!isBoardFileSrc(src) || own.fetching.has(src)) continue;
        const lostAt = own.lost.get(src);
        if (lostAt !== undefined && now - lostAt < FETCH_AGAIN_AFTER_MS) continue;
        own.lost.delete(src);
        own.fetching.add(src);
        void fetchInto(own, api, fileId, src, own.life.signal);
      }
    },
    [api],
  );

  const retry = useCallback(() => {
    const own = ledger.current;
    own.failed.clear();
    if (own.last) upload(own.last.elements, own.last.files);
  }, [upload]);

  return useMemo(() => ({ upload, uploadBlob, fetchMissing, retry }), [upload, uploadBlob, fetchMissing, retry]);
}

const srcOf = (element: BoardElement): unknown => (element.customData as { src?: unknown } | undefined)?.src;

/**
 * File ids of the live pictures on the page not yet stored for this class:
 * never stamped, or stamped with another class's address by a template or a
 * paste, which this class's students would be refused.
 */
function unstamped(elements: readonly BoardElement[], sessionId: string): Set<string> {
  const ids = new Set<string>();
  for (const element of elements) {
    const { fileId } = element;
    if (element.type === "image" && !element.isDeleted && typeof fileId === "string" && !isClassFileSrc(srcOf(element), sessionId)) {
      ids.add(fileId);
    }
  }
  return ids;
}

/**
 * Send one of the tutor's pictures. Resolves with its src, with the error the
 * tutor is told about, or with nothing once the board has gone.
 */
async function put(
  own: Ledger,
  sessionId: string,
  fileId: string,
  file: BoardFile,
  signal: AbortSignal,
): Promise<string | Error | null> {
  try {
    if (!BOARD_FILE_TYPES.includes(file.mimeType)) throw new Refusal(WRONG_TYPE);
    return await send(own, sessionId, blobOf(file), fileId, signal);
  } catch (error) {
    // Neither failed nor refused: a board mounted again sends it.
    if (signal.aborted) return null;
    if (error instanceof Refusal) own.refused.add(fileId);
    else own.failed.set(fileId, Date.now());
    return error instanceof Refusal ? error : new Error(UPLOAD_FAILED);
  } finally {
    own.sending.delete(fileId);
  }
}

/** Store one file, in an upload slot. Throws a `Refusal`, an AbortError, or `UPLOAD_FAILED`. */
async function send(own: Ledger, sessionId: string, blob: Blob, fileId: string, signal: AbortSignal): Promise<string> {
  if (!BOARD_FILE_TYPES.includes(blob.type)) throw new Refusal(WRONG_TYPE);
  if (blob.size > MAX_BOARD_FILE_BYTES) throw new Refusal(TOO_BIG);
  await slot(own);
  try {
    signal.throwIfAborted();
    const id = isBoardFileId(fileId) ? fileId : null;
    const form = new FormData();
    // The name only gives the stored file its extension, which `/api/media` serves its type by.
    form.set("file", blob, `${id ?? "picture"}.${blob.type.slice("image/".length)}`);
    if (id) form.set("id", id);
    const response = await within(uploadMs(blob.size), signal, (cut) =>
      fetch(`/studio/${sessionId}/board-file/`, { method: "POST", body: form, signal: cut }),
    );
    if (REFUSALS[response.status]) throw new Refusal(REFUSALS[response.status]);
    const src: unknown = response.ok ? ((await response.json()) as { src?: unknown }).src : null;
    if (!isClassFileSrc(src, sessionId)) throw new Error(`The upload was answered ${response.status}.`);
    own.stored.set(fileId, src);
    return src;
  } catch (error) {
    if (error instanceof Refusal || signal.aborted) throw error;
    throw new Error(UPLOAD_FAILED, { cause: error });
  } finally {
    release(own);
  }
}

/** Wait for an upload slot. */
function slot(own: Ledger): Promise<void> {
  if (own.busy < AT_ONCE) {
    own.busy++;
    return Promise.resolve();
  }
  return new Promise((go) => own.waiting.push(go));
}

/** A finished upload hands its slot straight to the next in line. */
function release(own: Ledger) {
  const next = own.waiting.shift();
  if (next) next();
  else own.busy--;
}

/** Fetch one stored picture into Excalidraw, or give it up for a while after `FETCH_TRIES`. */
async function fetchInto(own: Ledger, api: FilesApi, fileId: string, src: string, signal: AbortSignal) {
  try {
    for (let attempt = 0; attempt < FETCH_TRIES; attempt++) {
      if (attempt > 0 && !(await pause(BACKOFF_MS * 2 ** (attempt - 1), signal))) return;
      const file = await download(fileId, src, signal).catch(() => null);
      if (signal.aborted) return;
      if (file) return api.addFiles([file]);
    }
    own.lost.set(src, Date.now());
  } finally {
    own.fetching.delete(src);
  }
}

/** One try at a stored picture, as Excalidraw holds files; null for anything that is not one. */
async function download(fileId: string, src: string, signal: AbortSignal): Promise<BoardFile | null> {
  const blob = await within(DOWNLOAD_MS, signal, async (cut) => {
    const response = await fetch(src, { credentials: "same-origin", signal: cut });
    return response.ok ? await response.blob() : null;
  });
  if (!blob || !BOARD_FILE_TYPES.includes(blob.type)) return null;
  return { id: fileId, mimeType: blob.type, dataURL: await dataUrlOf(blob), created: Date.now() };
}

/**
 * `run` with a signal that aborts when `signal` does or after `ms`, whichever
 * is first. By hand: `AbortSignal.any` needs Safari 17.4.
 */
async function within<T>(ms: number, signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cut = new AbortController();
  const stop = () => cut.abort();
  const timer = setTimeout(stop, ms);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await run(cut.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

/** Wait `ms`, unless the board goes first. Resolves with whether it waited the whole time. */
function pause(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve(false);
      },
      { once: true },
    );
  });
}

function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * The picture's bytes, out of the `data:` URL Excalidraw holds. Decoded by
 * hand: `fetch(dataURL)` would do it in one line, and the CSP's connect-src,
 * which has no `data:`, refuses it.
 */
function blobOf({ dataURL, mimeType }: BoardFile): Blob {
  const text = atob(dataURL.slice(dataURL.indexOf(",") + 1));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}
