"use client";

import dynamic from "next/dynamic";
import { type ComponentType, type MutableRefObject, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownToLine, LocateFixed, Lock, LockOpen, Maximize2, Minimize2, Pointer, RotateCw, Scan, X } from "lucide-react";
import { ConnectionState, type Participant, type Room, RoomEvent } from "livekit-client";

/**
 * Excalidraw ships its own stylesheet and does NOT inject it.
 *
 * Without this line the component still mounts and still works — it simply
 * renders unstyled. What a tutor sees is raw DOM: the "hold mouse wheel or
 * spacebar" help text as body copy, a bare "Shapes" label, an unlabelled
 * checkbox, and the toolbar icons at their natural SVG size, which is a
 * padlock roughly 400px tall filling the canvas.
 *
 * It looks like the board is broken. It is the one import that makes it a
 * whiteboard rather than a pile of divs, and nothing type-checks or lints for
 * its absence — the only test that catches it is looking at the screen.
 *
 * Imported here rather than in `globals.css` so it loads with the dynamic
 * chunk: a lesson that never opens the board does not download it.
 */
import "@excalidraw/excalidraw/index.css";

import {
  BOARD_TOPIC,
  type BoardElement,
  type BoardFrame,
  type BoardView,
  GROW_EVERY_MS,
  MAX_MESSAGE_BYTES,
  SNAPSHOT_INTERVAL_MS,
  type SentStroke,
  changedSince,
  erased,
  extend,
  fitWidth,
  mayModerate,
  outsideView,
  parseBoardFrame,
  publishDelay,
  reconcile,
  spaceBelow,
  splitGrowth,
  strokesFrame,
  validateEmbeddable,
} from "@/lib/studio/board";
import {
  BOARD_FILE_TYPES,
  BOARD_PAGE_WIDTH,
  MAX_PDF_PAGES,
  type StoredPage,
  isClassFileSrc,
  layoutPages,
} from "@/lib/studio/board-files";
import { fromStudent } from "@/lib/studio/channel";
import { fromTutor } from "@/lib/studio/moderation";
import { type BoardPage, DEFAULT_PAPER, FIRST_PAGE_ID, MAX_PAGES, PAPER_COLOURS, type Paper } from "@/lib/studio/pages";

import { ALL_PAGES_USED, BoardPages, type Rail } from "./BoardPages";
import { BoardScroll } from "./BoardScroll";
import { LaserLayer } from "./LaserLayer";
import { type ImportPdf, type Layout, PdfImport } from "./PdfImport";
import { type Ink, PenMenu } from "./PenMenu";
import { LOCKED, TOO_OLD, UNREADABLE, renderPdfPages } from "./pdf-pages";
import { boardSaver, keptElements, keptPages, whenIdle } from "./save-board";
import { BOARD_FULL, type BoardFile, CLASS_ENDED, type FilesApi, TOO_BIG, UPLOAD_FAILED, useBoardFiles } from "./useBoardFiles";
import { say } from "./useRetell";
import { type ViewApi, useTutorView } from "./useTutorView";

/**
 * The shared whiteboard.
 *
 * Excalidraw (MIT) over LiveKit's own data channel — no second realtime
 * service, no Yjs bridge. `src/lib/studio/board.ts` holds the merge rule and
 * the reasoning; this file is the wiring.
 *
 * ## Loaded only in the browser, and only when opened
 *
 * `ssr: false` is not optional: Excalidraw touches `window` at module scope
 * and server-rendering it throws. It is also ~1MB, so a lesson where nobody
 * opens the board never pays for it — which matters on the phone connections
 * §5.7.1 says this architecture turns on.
 */

const loadCanvas = async () => {
  // Fonts from this origin (scripts/copy-excalidraw-fonts.mjs puts them there);
  // esm.sh is only Excalidraw's fallback (see the CSP in next.config.ts). Set before the import.
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
  // One paint a frame however many updates land in it: a class's boards take a
  // stroke's new points thirty times a second, with the camera gliding as well.
  (window as { EXCALIDRAW_THROTTLE_RENDER?: boolean }).EXCALIDRAW_THROTTLE_RENDER = true;
  const mod = await import("@excalidraw/excalidraw");
  const Canvas = mod.Excalidraw as unknown as ComponentType<Record<string, unknown> & { children?: ReactNode }>;
  /**
   * Our own menu, so Excalidraw's GitHub / "Follow us" / Discord links and
   * its theme switch never appear inside a lesson. Nor does its background
   * colour: that changed the tutor's screen alone, and white ink on their
   * dark page was white ink on the class's white one. A page's colour is the
   * pen box's Paper now, which every screen shows.
   *
   * Built ONCE, here: the canvas's memo compares `children` by identity, and
   * a menu rebuilt per render would repaint the whole board on every stroke.
   */
  const Menu = "MainMenu" in mod ? mod.MainMenu : undefined;
  const menu = Menu ? (
    <Menu>
      <Menu.DefaultItems.SaveAsImage />
      <Menu.DefaultItems.Export />
      <Menu.DefaultItems.SearchMenu />
      <Menu.DefaultItems.ClearCanvas />
      <Menu.Separator />
      <Menu.DefaultItems.Help />
    </Menu>
  ) : null;
  return function StudioCanvas(props: Record<string, unknown>) {
    return <Canvas {...props}>{menu}</Canvas>;
  };
};

/** Fetched ahead for a tutor with the line for it, so the board opens at once. */
export function preloadBoard() {
  loadCanvas().catch(() => undefined);
}

const Excalidraw = dynamic(loadCanvas, {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Opening the board…
      </p>
    </div>
  ),
});

/**
 * Constant, not inline: Excalidraw is `memo`ised and an inline object or
 * callback is a new prop every render, which repainted the whole canvas on
 * every pointer move while drawing.
 */
const CANVAS_ACTIONS = {
  // Nobody signs in to Excalidraw's cloud from inside a lesson, and
  // "Save to..." offers exactly that.
  saveToActiveFile: false,
  loadScene: false,
  toggleTheme: false,
  changeViewBackgroundColor: false,
  export: { saveFileToDisk: true },
};

/**
 * The tutor's board takes pictures. Each is stored once and reaches the class
 * as an address on the element (`useBoardFiles`), so it shows on every screen
 * and in the record.
 */
const TUTOR_UI = { canvasActions: CANVAS_ACTIONS, tools: { image: true } };

/** Nobody else's board has tools to pick from. Said anyway, so that no default of Excalidraw's turns pictures on. */
const VIEW_UI = { canvasActions: CANVAS_ACTIONS, tools: { image: false } };

const ONLY_PICTURES = "Only JPEG, PNG or WebP pictures can go on the board.";
const UNREADABLE_PICTURE = "That picture could not be read, so it was not added.";

/**
 * Excalidraw asks for a picture's file id before it puts the picture down,
 * and a throw here refuses it: the picture comes off the board and the tutor
 * reads why. An SVG can carry script, and the server stores nothing but these
 * three. Undefined lets Excalidraw name the file itself.
 */
function onlyBoardPictures(file: File): undefined {
  if (!BOARD_FILE_TYPES.includes(file.type)) throw new Error(ONLY_PICTURES);
  return undefined;
}

/** A fresh tie-break value, for an element this screen changes itself. Only ever called from a handler. */
const nonce = () => Math.floor(Math.random() * 2 ** 31);

const srcOf = (element: BoardElement): unknown => (element.customData as { src?: unknown } | undefined)?.src;

/**
 * The picture a page is, if it is one: the highest locked picture at least a
 * board page across, which is how an imported PDF page or a snapshot sits.
 */
function pagePicture(elements: readonly BoardElement[]): BoardElement | undefined {
  let top: BoardElement | undefined;
  for (const element of elements) {
    if (element.type !== "image" || element.isDeleted || !element.locked || Number(element.width) < BOARD_PAGE_WIDTH) continue;
    if (!top || Number(element.y) < Number(top.y)) top = element;
  }
  return top;
}

/** A PDF's name, short enough for a page's tab. */
function shortName(name: string): string {
  const bare = name.replace(/\.pdf$/i, "").trim() || "PDF";
  return bare.length > 24 ? `${bare.slice(0, 23).trimEnd()}…` : bare;
}

/** What the tutor is told once a PDF is on the board. */
function imported(name: string, layout: Layout, pages: number, skipped: number, boardFull: boolean): string {
  const added =
    layout === "scroll"
      ? `Added ${pages === 1 ? "1 page" : `all ${pages} pages`} of ${name} to one long page.`
      : `Added ${pages === 1 ? "1 page" : `${pages} pages`} from ${name}.`;
  if (skipped === 0) return added;
  const left = skipped === 1 ? "The last page was" : `The last ${skipped} pages were`;
  const why = boardFull ? `a lesson's board holds ${MAX_PAGES} pages` : `one PDF brings at most ${MAX_PDF_PAGES} pages`;
  return `${added} ${left} left out: ${why}.`;
}

/**
 * Why a PDF or a picture from elsewhere was not added, for the tutor. The
 * uploads' own sentences say the picture is still on their screen, which these
 * never were.
 */
function notAdded(error: unknown, what: "The PDF" | "The picture"): Error {
  const message = error instanceof Error ? error.message : "";
  if ([LOCKED, UNREADABLE, TOO_OLD, CLASS_ENDED, ALL_PAGES_USED, ONLY_PICTURES].includes(message)) return error as Error;
  const why =
    message === BOARD_FULL
      ? "the class's board holds as many pictures as it can."
      : message === TOO_BIG
        ? "it is over 10 MB."
        : `${what === "The PDF" ? "a page" : "it"} did not upload. Check the connection, then try again.`;
  return new Error(`${what} was not added: ${why}`, { cause: error });
}

/**
 * How long after this screen asks for the board it accepts strokes from a
 * seat other than the tutor's: the answer to a reloading tutor's catch-up can
 * come from the student holding the board.
 */
const CATCH_UP_WINDOW_MS = 15_000;

/** How long the room gets to answer a catch-up before the saved board is used. */
const RESTORE_AFTER_MS = 2_000;

/** The longest End class waits for the last save: a dead connection must not keep a tutor in the room. */
const FLUSH_MS = 6_000;

/** More text than a page the server would keep (`board/route.ts`), so a stream past it is not one. */
const MAX_STREAM = 4_000_000;

const RESTORED = "Board restored from the last save.";

/** How long the "restored" note stays before it gets out of the way. */
const NOTE_FADES_MS = 8_000;

const TOO_FULL = "This page is too full to save. Add a page and carry on there, so the class record keeps all of it.";

/** Everything on the page, never larger than life: one word filled the screen, and an empty page went to 3,000%. */
const FIT = { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1 };

type Camera = Pick<BoardView, "scrollX" | "scrollY" | "zoom">;

/**
 * The slice of Excalidraw's imperative API this component uses.
 *
 * Declared here rather than imported: `@excalidraw/excalidraw`'s own
 * `ExcalidrawImperativeAPI` type pulls its whole element type graph into every
 * file that mentions it. A narrow local type also means a breaking change
 * upstream surfaces as a type error here instead of silently widening.
 *
 * `captureUpdate` is required on purpose. Left out, Excalidraw files what WE
 * put on the canvas under the tutor's next Undo: turn to page 2, draw a line,
 * undo it, and page 1's strokes landed on page 2 for the whole class. Only the
 * pen box's restyle of the tutor's own selection, and Lock or Unlock pictures,
 * are `IMMEDIATELY`: an Undo each.
 */
type BoardApi = ViewApi &
  FilesApi & {
  updateScene: (scene: {
    elements?: readonly BoardElement[];
    appState?: Partial<Camera & Ink & { viewBackgroundColor: string }>;
    captureUpdate: "NEVER" | "IMMEDIATELY";
  }) => void;
  getSceneElementsIncludingDeleted: () => readonly BoardElement[];
  scrollToContent: (target?: undefined, opts?: typeof FIT) => void;
  setActiveTool: (tool: { type: "laser" | "freedraw" }) => void;
  history: { clear: () => void };
};

/** LiveKit's own record of who sent something. */
type Sender = { identity?: string; attributes?: Readonly<Record<string, string>> };

type Props = {
  room: Room;
  roomId: string;
  /** The class the board is saved under. */
  sessionId: string;
  /** An observer may read the board but never write to it. */
  canDraw: boolean;
  /**
   * May this seat send anything at all? A view-only student can: they answer a
   * reloading tutor's catch-up with the board they are holding. An invisible
   * observer cannot, and their token would refuse it anyway.
   */
  canPublish?: boolean;
  /**
   * May this seat hold a laser of its own? A student's seat that may send.
   * Left out, it is read from the role signed into this seat's token: a
   * parent sitting in watches the lesson, and every screen drew their laser.
   */
  canPoint?: boolean;
  /** Full screen for the stage the board sits on, owned by the classroom. */
  fullscreen?: { on: boolean; toggle: () => void };
  /** Filled with "save the board now", which End class awaits. */
  flushRef?: MutableRefObject<(() => Promise<void>) | null>;
  /** Filled, on the tutor's board, with what puts a picture from elsewhere on it. */
  picturesRef?: MutableRefObject<BoardPictures | null>;
};

/** What a picture from outside the board, a frame of a shared screen, goes onto it through. */
export type BoardPictures = {
  /**
   * The picture on a new page after the open one, locked, its tab named
   * `name`, and opened for the tutor and the class. Resolves once it is there.
   * Rejects with a sentence for the tutor: the lesson is out of pages, or the
   * picture is not a JPEG, PNG or WebP, or did not upload.
   */
  addPicturePage: (picture: Blob, name: string) => Promise<void>;
};

/**
 * Put a frame of strokes (`strokesFrame`) on the wire, to the room or to a few
 * people in it. Returns its size, which paces the next send.
 *
 * Reliable, not lossy. A dropped stroke is permanent and silent: the person
 * who drew it watches it vanish and has no way to know why.
 */
function send(room: Room, frame: string, to?: string[]): number {
  // LiveKit logs a send it refuses, whatever catches it.
  if (room.state !== ConnectionState.Connected) return 0;
  const bytes = new TextEncoder().encode(frame);
  const options = { topic: BOARD_TOPIC, ...(to ? { destinationIdentities: to } : {}) };
  const sending: Promise<unknown> =
    bytes.byteLength <= MAX_MESSAGE_BYTES
      ? room.localParticipant.publishData(bytes, { reliable: true, ...options })
      : room.localParticipant.sendText(frame, options);
  void sending.catch(() => undefined);
  return bytes.byteLength;
}

/** A press on `LaserLayer`'s canvas, which is only there to take one while a laser is in hand. */
const pointing = (event: { target: EventTarget }) => event.target instanceof HTMLElement && "laser" in event.target.dataset;

export function Board({
  room,
  roomId,
  sessionId,
  canDraw,
  canPublish = false,
  canPoint = canPublish && fromStudent(room.localParticipant),
  fullscreen,
  flushRef,
  picturesRef,
}: Props) {
  const [api, setApi] = useState<BoardApi | null>(null);
  const onApi = useCallback((instance: unknown) => setApi(instance as BoardApi), []);

  /** The open page's paper, the same on every screen. The rail has it with the page. */
  const [paper, setPaper] = useState<Paper>(DEFAULT_PAPER);
  /** The pen box's, handed what Excalidraw reports, so its chip shows what Excalidraw's own panel set. */
  const penSync = useRef<((ink: Partial<Ink>) => void) | null>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  /** The tutor's is Excalidraw's own tool; anybody else's is `LaserLayer`'s, since their board only pans. */
  const [laser, setLaser] = useState(false);
  const putLaserDown = useCallback(() => setLaser(false), []);

  /**
   * What the room has been told, when an operator reached into the lesson.
   *
   * Nobody watches their board empty itself and is left guessing. The sentence
   * is `roomNoticeFor`'s, written for the people in the room — never the
   * operator's own reason, which may name a safeguarding concern or a
   * suspicion that is not yet a fact and is kept to the audit trail.
   */
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * The page on the canvas, and every other page's strokes.
   *
   * Every frame names its page, so a stroke drawn on page 2 lands on page 2
   * here whatever this screen has open — it used to land on top of page 1.
   * The open page's strokes are the canvas; the rest wait here.
   */
  const openId = useRef(FIRST_PAGE_ID);
  const store = useRef(new Map<string, readonly BoardElement[]>());
  /** The open page as `onChange` last handed it over, for when the canvas is already gone. */
  const latest = useRef<readonly BoardElement[]>([]);
  /** Where this screen was on each page, so turning back finds the place. */
  const cameras = useRef(new Map<string, Camera>());

  /**
   * By page, the version of each element the room last had from here, or this
   * screen from the room. Newer than this goes out, and only newer is taken
   * in: that stops an echo, and it stops an old copy that was overtaken on the
   * way from bringing back a stroke already rubbed out.
   */
  const known = useRef(new Map<string, Map<string, number>>());
  const knownOn = useCallback((page: string) => {
    const on = known.current.get(page) ?? new Map<string, number>();
    known.current.set(page, on);
    return on;
  }, []);
  /** By page, what was last sent of each stroke still being drawn, so the next frame carries only its new points. */
  const sent = useRef(new Map<string, Map<string, SentStroke>>());

  const strokesOn = useCallback(
    (page: string): readonly BoardElement[] =>
      page === openId.current
        ? (api?.getSceneElementsIncludingDeleted() ?? latest.current)
        : (store.current.get(page) ?? []),
    [api],
  );

  const rail = useRef<Rail | null>(null);
  const onTutorPage = useCallback((page: string) => rail.current?.open(page), []);
  const choosePaper = useCallback((next: Paper) => rail.current?.paper(next), []);
  const view = useTutorView({ room, api, openId, leads: canDraw, onTutorPage });
  const { onChange: onCamera, sendView, turned, heard } = view;
  const paintBars = useRef<((elements: readonly BoardElement[], view: BoardView) => void) | null>(null);

  /* ------------------------------------------------------------------- send */

  const publishTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const publishFrom = useRef(0);

  /** Send what changed since the last send. Held while the connection is down, and sent when it is back. */
  const publish = useCallback(() => {
    clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    if (room.state !== ConnectionState.Connected) return;
    const page = openId.current;
    const on = knownOn(page);
    const diff = changedSince(latest.current, on);
    if (diff.length === 0) return;
    const drawing = sent.current.get(page) ?? new Map<string, SentStroke>();
    sent.current.set(page, drawing);
    const { whole, grow } = splitGrowth(diff, drawing, on);
    for (const element of diff) on.set(element.id, element.version);
    const bytes = send(room, strokesFrame(whole, page, grow));
    publishFrom.current = Date.now() + (whole.length > 0 ? publishDelay(bytes) : GROW_EVERY_MS);
  }, [room, knownOn]);

  // The last strokes go out with the board, or before it changes rooms.
  useEffect(
    () => () => {
      if (publishTimer.current) publish();
    },
    [publish],
  );

  /** A page that is not on the canvas, out to the room: whatever on it the room has not had. */
  const sendPage = useCallback(
    (page: string) => {
      if (room.state !== ConnectionState.Connected) return;
      const on = knownOn(page);
      const diff = changedSince(store.current.get(page) ?? [], on);
      if (diff.length === 0) return;
      for (const element of diff) on.set(element.id, element.version);
      send(room, strokesFrame(diff, page));
    },
    [room, knownOn],
  );

  /** Strokes from somewhere else, onto the page they belong to. Returns the ones that were news. */
  const merge = useCallback(
    (page: string, incoming: readonly BoardElement[]) => {
      const on = knownOn(page);
      const fresh = incoming.filter((element) => element.version > (on.get(element.id) ?? -1));
      if (fresh.length === 0) return fresh;
      // Before the canvas has them, so that its own report of them is not news to send.
      for (const element of fresh) on.set(element.id, element.version);
      const merged = reconcile(strokesOn(page), fresh);
      if (api && page === openId.current) api.updateScene({ elements: merged, captureUpdate: "NEVER" });
      else store.current.set(page, merged);
      return fresh;
    },
    [api, knownOn, strokesOn],
  );

  /* ---------------------------------------------------------------- receive */

  /** When this screen last asked the room for the board; 0 is never. */
  const askedAt = useRef(0);
  /**
   * Strokes and pages come from the tutor. Students hold `canPublishData` (they
   * answer catch-ups, raise hands, chat), so without this a student with
   * devtools could draw on, or erase, the tutor's board — and the forgery
   * would land in the tutor's next saved still, the lesson's evidence.
   * The one exception is the answer to this screen's own catch-up.
   */
  const trusts = useCallback(
    (sender?: Sender) => fromTutor(sender) || Date.now() - askedAt.current < CATCH_UP_WINDOW_MS,
    [],
  );
  /** What came back, and from whom: those pages are not restored, and those people are not told. */
  const answeredPages = useRef(new Set<string>());
  const answeredBy = useRef(new Set<string>());

  useEffect(() => {
    if (!api) return;

    const read = (text: string): BoardFrame | null => {
      try {
        return parseBoardFrame(JSON.parse(text));
      } catch {
        // A malformed packet is dropped, never thrown: one bad frame must not
        // take the board down for the rest of the lesson.
        return null;
      }
    };

    const takeStrokes = (frame: Extract<BoardFrame, { kind: "elements" }>, sender: string) => {
      const page = frame.page ?? openId.current;
      answeredPages.current.add(page);
      answeredBy.current.add(sender);
      // New points go only onto the copy they follow on from, the version they
      // were sent after. A screen without it waits for the whole stroke, which comes when the pen lifts.
      const on = knownOn(page);
      const grown = (frame.grow ?? []).flatMap((growth) => {
        const copy = on.get(growth.id) === growth.base ? strokesOn(page).find(({ id }) => id === growth.id) : undefined;
        const next = copy && extend(copy, growth);
        return next ? [next] : [];
      });
      const fresh = merge(page, [...frame.elements, ...grown]);
      // A tutor whose board never says where it is (a tab from before it did)
      // is followed by the work instead: a stroke past the edge of a small
      // screen brings the whole page into view.
      if (canDraw || heard() || page !== openId.current) return;
      if (outsideView(fresh, api.getAppState())) api.scrollToContent(undefined, FIT);
    };

    /**
     * Somebody arrived and has nothing. Send them every page, to them alone.
     *
     * The tutor answers while there is one: a class of five answering at once
     * is five boards down one phone. With no tutor here, or when it is the
     * tutor who is back with an empty board, whoever still holds it does, the
     * view-only student included. Erased strokes go too: somebody who lost the
     * connection for a minute still has them on screen.
     */
    const answer = (asker?: string) => {
      if (!asker || !(canDraw || canPublish)) return;
      const tutor = [...room.remoteParticipants.values()].find((person) => fromTutor(person));
      if (!canDraw && tutor && tutor.identity !== asker) return;
      for (const page of [openId.current, ...store.current.keys()]) {
        const held = strokesOn(page);
        if (held.length > 0) send(room, strokesFrame(held, page), [asker]);
      }
      sendView(asker);
    };

    /**
     * `participant` is LiveKit's record of who sent this, resolved from the
     * packet's sender identity — never anything inside the payload.
     */
    const onData = (
      payload: Uint8Array,
      participant: Sender | undefined,
      _kind: unknown,
      topic?: string,
      _encryption?: unknown,
      identity?: string,
    ) => {
      if (topic !== BOARD_TOPIC) return;
      const frame = read(new TextDecoder().decode(payload));
      if (!frame) return;
      if (frame.kind === "catch-up") return answer(participant?.identity);
      if (frame.kind === "elements") {
        if (participant?.identity && trusts(participant)) takeStrokes(frame, participant.identity);
        return;
      }

      /**
       * An operator has cleared the board, or has something to tell the room.
       * Only the server may, and `mayModerate` decides it from LiveKit's own
       * record of the sender.
       */
      if (!mayModerate(participant, identity)) return;
      if (frame.notice) setNotice(frame.notice);
      if (frame.kind === "notice") return;
      /**
       * Every page, not only the open one: the others are cleared where they
       * wait, so opening one later cannot bring the erased strokes back. The
       * new versions are NOT noted as known, so the tutor's board passes the
       * erase on to anybody the server's frame missed.
       */
      for (const [page, kept] of store.current) store.current.set(page, erased(kept));
      api.updateScene({ elements: erased(api.getSceneElementsIncludingDeleted()), captureUpdate: "NEVER" });
      // Or Undo would put back what the team has just taken down.
      api.history.clear();
    };

    /** A page too big for one packet. Strokes only: nobody clears a board this way. */
    const onStream = async (reader: AsyncIterable<string>, { identity }: { identity: string }) => {
      const sender = room.remoteParticipants.get(identity);
      if (!sender || !trusts(sender)) return;
      let text = "";
      try {
        for await (const part of reader) {
          text += part;
          if (text.length > MAX_STREAM) return;
        }
      } catch {
        // Cut off with the connection; the catch-up that follows brings the page.
        return;
      }
      const frame = read(text);
      if (frame?.kind === "elements") takeStrokes(frame, identity);
    };

    room.on(RoomEvent.DataReceived, onData);
    room.registerTextStreamHandler(BOARD_TOPIC, (reader, from) => void onStream(reader, from));
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.unregisterTextStreamHandler(BOARD_TOPIC);
    };
  }, [room, api, canDraw, canPublish, trusts, merge, knownOn, strokesOn, sendView, heard]);

  /**
   * Ask the room for whatever is already drawn.
   *
   * On arriving, as soon as the canvas can show it. Again on every new
   * connection, because what was drawn while this one was down went to
   * everybody else. And, for the class, when the tutor comes back, because
   * what the tutor drew on their own went to nobody.
   */
  useEffect(() => {
    if (!api || !(canDraw || canPublish)) return;
    const ask = () => {
      if (room.state !== ConnectionState.Connected) return;
      askedAt.current = Date.now();
      say(room, BOARD_TOPIC, JSON.stringify({ catchUp: true }));
    };
    const onConnected = () => {
      if (canDraw) publish();
      ask();
    };
    // A short drop LiveKit mended itself: what was held while it lasted goes out.
    const onReconnected = () => {
      if (canDraw) publish();
      sendView();
    };
    const onActive = (person: Participant) => {
      if (!canDraw && fromTutor(person)) ask();
    };
    ask();
    room
      .on(RoomEvent.Connected, onConnected)
      .on(RoomEvent.Reconnected, onReconnected)
      .on(RoomEvent.ParticipantActive, onActive);
    return () => {
      room
        .off(RoomEvent.Connected, onConnected)
        .off(RoomEvent.Reconnected, onReconnected)
        .off(RoomEvent.ParticipantActive, onActive);
    };
  }, [room, api, canDraw, canPublish, publish, sendView]);

  // The open page's colour, on every screen. The graph lines are the `gridModeEnabled`
  // prop below: set as a prop, Excalidraw offers no toggle of its own to undo it on one screen.
  useEffect(() => {
    api?.updateScene({ appState: { viewBackgroundColor: PAPER_COLOURS[paper.colour] }, captureUpdate: "NEVER" });
  }, [api, paper.colour]);

  // A page opened before the canvas existed (a template dropped in while it
  // loaded) goes on now, and from there out to the room.
  useEffect(() => {
    const early = api ? store.current.get(openId.current) : undefined;
    if (!api || !early) return;
    store.current.delete(openId.current);
    api.updateScene({ elements: early, captureUpdate: "NEVER" });
  }, [api]);

  /* ------------------------------------------------------------- the record */

  const saver = useRef<ReturnType<typeof boardSaver> | null>(null);
  /** Calls off the timed save while it waits, for its time or for the browser to be idle. */
  const saveDue = useRef<(() => void) | null>(null);
  const savedAt = useRef(0);

  /** Save the open page, if it changed since it was last saved. */
  const save = useCallback((final = false) => {
    saveDue.current?.();
    saveDue.current = null;
    void saver.current?.save(openId.current, final);
  }, []);

  useEffect(() => {
    if (!canDraw) return;
    const own = boardSaver({
      sessionId,
      elementsOf: (page) => (page === openId.current ? latest.current : (store.current.get(page) ?? [])),
      onTooFull: () => setNotice(TOO_FULL),
      onSend: () => {
        savedAt.current = Date.now();
      },
    });
    saver.current = own;
    /**
     * What is still waiting goes when the board does — closed, or hidden
     * behind another tab or app, which is often the last moment a phone or a
     * laptop lid gives a page to run.
     */
    const flush = () => {
      if (saveDue.current) save(true);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
      own.stop();
    };
  }, [canDraw, sessionId, save]);

  useEffect(() => {
    if (!canDraw || !flushRef) return;
    flushRef.current = async () => {
      if (publishTimer.current) publish();
      await Promise.race([
        saver.current?.flush(openId.current),
        new Promise((resolve) => setTimeout(resolve, FLUSH_MS)),
      ]);
    };
    return () => {
      flushRef.current = null;
    };
  }, [canDraw, flushRef, publish]);

  /* ------------------------------------------------------------- pictures */

  /**
   * A picture is stored: say where on every element showing it, on every
   * page, so it reaches the class and the saved board. A new version each,
   * outside Undo, which would otherwise take the address back off.
   */
  const stamp = useCallback(
    (fileId: string, src: string) => {
      const marked = (elements: readonly BoardElement[]) => {
        let changed = false;
        const next = elements.map((element) => {
          if (element.type !== "image" || element.isDeleted || element.fileId !== fileId || isClassFileSrc(srcOf(element), sessionId)) {
            return element;
          }
          changed = true;
          const customData = { ...(element.customData as Record<string, unknown> | undefined), src };
          return { ...element, status: "saved", customData, version: element.version + 1, versionNonce: nonce(), updated: Date.now() };
        });
        return changed ? next : null;
      };
      const open = api ? marked(api.getSceneElementsIncludingDeleted()) : null;
      // From there `onChange` sends it and saves it, like a stroke.
      if (api && open) api.updateScene({ elements: open, captureUpdate: "NEVER" });
      for (const [page, elements] of store.current) {
        const next = marked(elements);
        if (!next) continue;
        store.current.set(page, next);
        sendPage(page);
        void saver.current?.save(page);
      }
    },
    [api, sendPage, sessionId],
  );

  const files = useBoardFiles({ api, sessionId, onUploaded: stamp, onError: setNotice });
  /** What pictures the open page has, for the tutor's Lock and Unlock. */
  const [pictures, setPictures] = useState<"none" | "locked" | "free">("none");
  /** Whether anything is on the open page, for Space below. */
  const [written, setWritten] = useState(false);
  /** What `onChange` last looked for pictures in. A pointer move hands over the same again, and costs nothing. */
  const looked = useRef<{ elements: unknown; held: unknown; files: unknown }>({ elements: null, held: null, files: null });

  /**
   * Put back what nobody in the room could.
   *
   * A tutor whose tab crashed, or who was called back from a breakout with the
   * rest of the class, opens an empty board with nobody left holding it. So
   * does somebody from the team, whose token may not ask. Every page comes
   * back from its last save, the open one first, and goes on to whoever in the
   * room had none of it.
   */
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (!api || restoredOnce.current || (canPublish && !canDraw)) return;
    let live = true;
    const restore = async () => {
      const kept = await keptPages(sessionId);
      if (!live) return;
      let next = (kept.length > 0 && rail.current?.restore(kept)) || openId.current;

      const waiting = new Map(kept.flatMap(({ pageId, still }) => (still ? [[pageId, still] as const] : [])));
      for (const [page, still] of waiting) saver.current?.adopt(page, still);
      let restored = false;
      while (waiting.size > 0) {
        const page = waiting.has(next) ? next : [...waiting.keys()][0]!;
        const still = waiting.get(page)!;
        waiting.delete(page);
        next = openId.current;
        if (canDraw && answeredPages.current.has(page)) continue;
        const elements = await keptElements(sessionId, still);
        if (!live) return;
        const frame = parseBoardFrame({ page, elements });
        if (frame?.kind === "elements" && merge(page, frame.elements).length > 0) restored = true;
      }

      restoredOnce.current = true;
      if (!canDraw) return;
      if (restored) setNotice(RESTORED);
      const without = [...room.remoteParticipants.keys()].filter((identity) => !answeredBy.current.has(identity));
      if (without.length === 0) return;
      for (const page of [openId.current, ...store.current.keys()]) {
        const held = strokesOn(page);
        if (held.length > 0) send(room, strokesFrame(held, page), without);
      }
    };
    const timers = [setTimeout(restore, RESTORE_AFTER_MS)];
    // Somebody who may not ask also missed what was drawn since that save. The next one has it.
    if (!canDraw) timers.push(setTimeout(restore, RESTORE_AFTER_MS + SNAPSHOT_INTERVAL_MS));
    return () => {
      live = false;
      timers.forEach(clearTimeout);
    };
  }, [api, room, canDraw, canPublish, sessionId, merge, strokesOn]);

  /* ------------------------------------------------------------- the canvas */

  /** Every stroke, scroll, zoom and selection, so nothing here renders unless something did change. */
  const onChange = useCallback(
    (
      elements: readonly BoardElement[],
      state: BoardView & Partial<Ink> & { activeTool?: { type: string } },
      held?: Readonly<Record<string, BoardFile>>,
    ) => {
      latest.current = elements;
      paintBars.current?.(elements, state);
      onCamera(state);
      if (elements !== looked.current.elements || held !== looked.current.held || files !== looked.current.files) {
        looked.current = { elements, held, files };
        // Every screen fetches the pictures on the page it shows; the tutor's sends up the ones it put there.
        files.fetchMissing(elements);
        if (canDraw) {
          files.upload(elements, held ?? {});
          const live = elements.filter((element) => !element.isDeleted);
          const shown = live.filter((element) => element.type === "image");
          setPictures(shown.length === 0 ? "none" : shown.some((element) => !element.locked) ? "free" : "locked");
          setWritten(live.length > 0);
        }
      }
      if (!canDraw) return;
      setLaser(state.activeTool?.type === "laser");
      penSync.current?.(state);
      // With the pen in hand the pen box is the panel; for shapes and text, Excalidraw's own comes back.
      canvasBox.current?.toggleAttribute("data-pen", state.activeTool?.type === "freedraw");
      // The first change goes now, and the last is never left behind by a timer that was not set.
      if (!publishTimer.current) {
        const wait = publishFrom.current - Date.now();
        if (wait <= 0) publish();
        else publishTimer.current = setTimeout(publish, wait);
      }
      // Saved once the last save is half a minute old, the first change at once, when the browser is next idle.
      saveDue.current ??= whenIdle(() => save(), savedAt.current + SNAPSHOT_INTERVAL_MS - Date.now());
    },
    [canDraw, onCamera, publish, save, files],
  );

  /**
   * Open a page: keep the one being left, put this one's strokes on the canvas.
   *
   * What is shown is the rail's copy merged with everything that arrived for
   * the page while it was closed. Then only strokes this page holds that never
   * went out — a template just dropped in — are sent, tagged with the page, so
   * the class sees the template without being sent the page again.
   */
  const openPage = useCallback(
    (page: BoardPage, own: boolean) => {
      const leaving = openId.current;
      if (page.id === leaving) return;
      // The last stroke on the page being left goes out first, to that page, and is kept.
      latest.current = strokesOn(leaving);
      if (canDraw) publish();
      if (saveDue.current) save(true);
      store.current.set(leaving, latest.current);
      if (api) {
        const { scrollX, scrollY, zoom } = api.getAppState();
        cameras.current.set(leaving, { scrollX, scrollY, zoom });
      }

      openId.current = page.id;
      const shown = reconcile(page.elements, store.current.get(page.id) ?? []);
      store.current.delete(page.id);
      latest.current = shown;
      if (!api) {
        // No canvas yet: it goes on when the canvas arrives (the effect above).
        store.current.set(page.id, shown);
        return;
      }
      // Back where this screen was on this page. A new one opens at its top left, and one that came written on, whole.
      const camera = cameras.current.get(page.id);
      // An imported page across the screen, to read: fitted whole, a page of A4 was a postage stamp.
      const picture = camera ? undefined : pagePicture(shown);
      const across = picture && fitWidth(picture, api.getAppState());
      api.updateScene({
        elements: shown,
        appState: camera ?? across ?? { scrollX: 0, scrollY: 0, zoom: api.getAppState().zoom },
        captureUpdate: "NEVER",
      });
      if (!camera && !across && shown.some((element) => !element.isDeleted)) api.scrollToContent(undefined, FIT);
      // Or Undo would bring the last page's strokes onto this one.
      api.history.clear();
      turned(own);
      if (canDraw) publish();
    },
    [api, canDraw, publish, save, strokesOn, turned],
  );

  /** What the page rail reads when a page is left or saved as a template. */
  const getElements = useCallback(() => strokesOn(openId.current), [strokesOn]);

  /**
   * Locked, a picture is paper: a stroke that starts on it writes rather than
   * dragging it. Unlocked, it moves and resizes. Every picture on the page at
   * once, as one step Undo takes back, and out to the class like a stroke.
   */
  const lockPictures = useCallback(
    (locked: boolean) => {
      if (!api) return;
      const elements = api.getSceneElementsIncludingDeleted().map((element) =>
        element.type === "image" && !element.isDeleted && Boolean(element.locked) !== locked
          ? { ...element, locked, version: element.version + 1, versionNonce: nonce(), updated: Date.now() }
          : element,
      );
      api.updateScene({ elements, captureUpdate: "IMMEDIATELY" });
    },
    [api],
  );

  /** Clear board under everything on the page, to write the next step under the question. The class follows. */
  const makeSpace = useCallback(() => {
    if (!api) return;
    const scrollY = spaceBelow(api.getSceneElementsIncludingDeleted(), api.getAppState());
    if (scrollY !== null) api.updateScene({ appState: { scrollY }, captureUpdate: "NEVER" });
  }, [api]);

  /**
   * Stored pictures onto new pages after the open one, locked, the first of
   * them opened for the tutor and the class. Each page goes out with its
   * picture before the rail names it, so no screen opens one empty, and each is
   * saved, a second apart, so a reload has them. Resolves with how many pages
   * were added; none once `signal` is aborted.
   */
  const placePictures = useCallback(
    async (stored: readonly StoredPage[], names: readonly string[], layout: Layout, signal?: AbortSignal) => {
      const { convertToExcalidrawElements } = await import("@excalidraw/excalidraw");
      signal?.throwIfAborted();
      const placed = convertToExcalidrawElements(layoutPages(stored, layout)) as unknown as BoardElement[];
      const groups = layout === "pages" ? placed.map((picture) => [picture]) : [placed];
      const pages = groups
        .slice(0, Math.max(0, rail.current?.room() ?? 0))
        .map((elements, index) => ({ id: crypto.randomUUID(), name: names[index] ?? "", elements }));
      for (const { id, elements } of pages) {
        store.current.set(id, elements);
        sendPage(id);
      }
      const added = rail.current?.insert(pages) ?? [];
      for (const { id } of pages) if (!added.includes(id)) store.current.delete(id);
      saver.current?.keepEach(added);
      return added.length;
    },
    [sendPage],
  );

  /** A PDF onto the board, page by page: drawn, sent, then the next, so the class's line is never asked for two at once. */
  const importPdf = useCallback<ImportPdf>(
    async (file, layout, signal, onPage) => {
      const free = rail.current?.room() ?? 0;
      if (free <= 0) throw new Error(ALL_PAGES_USED);
      // A board page for each, so no more than the lesson has room for; one long page needs only one.
      const most = layout === "pages" ? Math.min(MAX_PDF_PAGES, free) : MAX_PDF_PAGES;
      const stored: StoredPage[] = [];
      try {
        const { skipped } = await renderPdfPages(file, {
          maxPages: most,
          signal,
          onPage: async ({ index, count, blob, width, height }) => {
            // Stopped while this page was being drawn: it is not sent either.
            signal.throwIfAborted();
            onPage(index + 1, count);
            const fileId = crypto.randomUUID();
            stored.push({ fileId, src: await files.uploadBlob(blob, fileId), width, height });
          },
        });
        // pdf.js opens a PDF with no pages, and there is nothing to put on the board.
        if (stored.length === 0) throw new Error(UNREADABLE);
        const short = shortName(file.name);
        const names = layout === "pages" ? stored.map((_, index) => `${short} · ${index + 1}`) : [short];
        const added = await placePictures(stored, names, layout, signal);
        if (added === 0) throw new Error(ALL_PAGES_USED);
        return imported(file.name, layout, layout === "pages" ? added : stored.length, skipped, most < MAX_PDF_PAGES);
      } catch (error) {
        if (signal.aborted) throw error;
        throw notAdded(error, "The PDF");
      }
    },
    [files, placePictures],
  );

  useEffect(() => {
    if (!canDraw || !picturesRef) return;
    picturesRef.current = {
      addPicturePage: async (picture, name) => {
        if ((rail.current?.room() ?? 0) <= 0) throw new Error(ALL_PAGES_USED);
        if (!BOARD_FILE_TYPES.includes(picture.type)) throw new Error(ONLY_PICTURES);
        const size = await createImageBitmap(picture).then(
          (bitmap) => {
            const { width, height } = bitmap;
            bitmap.close();
            return { width, height };
          },
          () => null,
        );
        if (!size) throw new Error(UNREADABLE_PICTURE);
        const fileId = crypto.randomUUID();
        const src = await files.uploadBlob(picture, fileId).catch((error: unknown) => {
          throw notAdded(error, "The picture");
        });
        if ((await placePictures([{ fileId, src, ...size }], [name], "pages")) === 0) throw new Error(ALL_PAGES_USED);
      },
    };
    return () => {
      picturesRef.current = null;
    };
  }, [canDraw, picturesRef, files, placePictures]);

  // The restore note is about a moment; it gets out of the way. An operator's
  // notice, or a page that cannot be saved, stays until dismissed.
  useEffect(() => {
    if (notice !== RESTORED) return;
    const timer = setTimeout(() => setNotice(null), NOTE_FADES_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const tool =
    "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold";
  const toolStyle = { borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" };

  return (
    <div className="studio-board-frame flex h-full w-full min-w-0 flex-col gap-2 overflow-hidden">
      <BoardPages
        room={room}
        roomId={roomId}
        canEdit={canDraw}
        canPublish={canDraw || canPublish}
        getElements={getElements}
        onOpenPage={openPage}
        onPaper={setPaper}
        trusts={trusts}
        railRef={rail}
        tools={
          <>
            {canDraw && <PenMenu api={api} paper={paper} onPaper={choosePaper} syncRef={penSync} />}
            {canDraw && <PdfImport onImport={importPdf} disabled={!api} />}
            {canDraw && pictures !== "none" && (
              <button
                type="button"
                onClick={() => lockPictures(pictures === "free")}
                aria-label={pictures === "free" ? "Lock pictures" : "Unlock pictures"}
                title={
                  pictures === "free"
                    ? "Lock the pictures on this page, so writing on them never moves them"
                    : "Unlock the pictures on this page, to move or resize them"
                }
                className={tool}
                style={toolStyle}
              >
                {pictures === "free" ? <Lock aria-hidden size={16} /> : <LockOpen aria-hidden size={16} />}
                <span className="hidden xl:inline">{pictures === "free" ? "Lock pictures" : "Unlock pictures"}</span>
              </button>
            )}
            {canDraw && written && (
              <button
                type="button"
                onClick={makeSpace}
                aria-label="Space below"
                title="Scroll to clear board under everything on this page"
                className={tool}
                style={toolStyle}
              >
                <ArrowDownToLine aria-hidden size={16} />
                <span className="hidden xl:inline">Space below</span>
              </button>
            )}
            {(canDraw || canPoint) && (
              <button
                type="button"
                onClick={() => (canDraw ? api?.setActiveTool({ type: laser ? "freedraw" : "laser" }) : setLaser((on) => !on))}
                aria-label="Laser pointer"
                aria-pressed={laser}
                title={
                  canDraw
                    ? laser
                      ? "Back to the pen"
                      : "Laser pointer: point without drawing (K)"
                    : laser
                      ? "Put the laser down (Esc)"
                      : "Laser pointer: point at the board for everyone to see"
                }
                className={tool}
                style={
                  laser
                    ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
                    : toolStyle
                }
              >
                <Pointer aria-hidden size={16} />
                {/* A student's row has room for the word, and the laser is theirs to find. */}
                <span className={canDraw ? "hidden xl:inline" : "hidden sm:inline"}>Laser</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                view.touched();
                api?.scrollToContent(undefined, FIT);
              }}
              title="Fit everything on this page into view"
              className={tool}
              style={toolStyle}
            >
              <Scan aria-hidden size={16} />
              <span className="hidden xl:inline">Fit</span>
            </button>
            {fullscreen && (
              <button
                type="button"
                onClick={fullscreen.toggle}
                title={fullscreen.on ? "Leave full board (Esc)" : "Full board: the board fills the screen"}
                className={tool}
                style={toolStyle}
              >
                {fullscreen.on ? <Minimize2 aria-hidden size={16} /> : <Maximize2 aria-hidden size={16} />}
                <span className="hidden sm:inline">{fullscreen.on ? "Exit full" : "Full board"}</span>
              </button>
            )}
          </>
        }
      />
      <div
        ref={canvasBox}
        // Excalidraw lists any "collaborators" it is handed; pointers are LaserLayer's now, and a class knows who is in it.
        // Its Library is hidden too, for everybody: its button, its sidebar and tab, and "Add to library", which lead to
        // a public site of other people's drawings, in front of a class. The sidebar only while the library is the tab
        // showing: it holds every tab's panel, so without `active` "Find on canvas" (Ctrl+F) opened an invisible one.
        className="relative min-h-0 flex-1 overflow-hidden rounded-[var(--ac-radius)] border [&_.UserList-Wrapper]:hidden! [&_.UserList]:hidden! [&[data-pen]_.selected-shape-actions]:hidden! [&_label:has(>.default-sidebar-trigger)]:hidden! [&_.default-sidebar:has([data-testid=library][data-state=active])]:hidden! [&_[id$=-trigger-library]]:hidden! [&_[data-testid=addToLibrary]]:hidden!"
        style={{ borderColor: "var(--ac-line)" }}
        // Pointing a laser is not looking somewhere else: the screen stays with the tutor.
        onPointerDownCapture={(event) => {
          if (!pointing(event)) view.touched();
        }}
        onPointerMoveCapture={(event) => {
          if (event.buttons && !pointing(event)) view.touched();
        }}
        onWheelCapture={view.touched}
        onKeyDownCapture={view.touched}
      >
        <Excalidraw
          excalidrawAPI={onApi}
          onChange={onChange}
          onPointerUpdate={canDraw ? view.onPointerUpdate : undefined}
          viewModeEnabled={!canDraw}
          gridModeEnabled={paper.style === "graph"}
          validateEmbeddable={validateEmbeddable}
          UIOptions={canDraw ? TUTOR_UI : VIEW_UI}
          generateIdForFile={canDraw ? onlyBoardPictures : undefined}
        />
        {/* After Excalidraw's canvases, so the first canvas on the page is still the board's own. */}
        {api && <LaserLayer room={room} api={api} openId={openId} on={laser && !canDraw} onStop={putLaserDown} />}
        {api && <BoardScroll api={api} paintRef={paintBars} />}
        {view.away && (
          <button
            type="button"
            onClick={view.follow}
            className="absolute left-1/2 top-3 z-10 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[length:var(--ac-text-sm)] font-semibold shadow-lg"
            style={{ background: "var(--ac-navy-500)", color: "#fff" }}
          >
            <LocateFixed aria-hidden size={16} />
            Follow your tutor
          </button>
        )}
        {notice && (
          /**
           * Floating over the canvas, not a banner above it: a banner pushed
           * the board down for the rest of the hour. `role="status"` rather
           * than `alert`: announced without stealing focus from whatever the
           * tutor is in the middle of saying or drawing.
           */
          <div
            role="status"
            className="absolute left-1/2 top-20 z-10 flex w-[min(36rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-2 rounded-[var(--ac-radius)] border py-1.5 pl-3 pr-1 text-[length:var(--ac-text-sm)] shadow-lg"
            style={{ borderColor: "var(--ac-warn)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          >
            <p className="min-w-0 flex-1">{notice}</p>
            {notice === UPLOAD_FAILED && (
              <button
                type="button"
                onClick={() => {
                  setNotice(null);
                  files.retry();
                }}
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
              >
                <RotateCw aria-hidden size={16} />
                Try again
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
              className="inline-flex shrink-0 items-center justify-center rounded-[var(--ac-radius-sm)]"
              style={{ color: "var(--ac-ink-2)", minHeight: 44, minWidth: 44 }}
            >
              <X aria-hidden size={18} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
