"use client";

import dynamic from "next/dynamic";
import { type ComponentType, type MutableRefObject, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Grid3x3, LocateFixed, Maximize2, Minimize2, Pointer, Scan, X } from "lucide-react";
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
  MAX_MESSAGE_BYTES,
  SNAPSHOT_INTERVAL_MS,
  changedSince,
  erased,
  mayModerate,
  outsideView,
  parseBoardFrame,
  publishDelay,
  reconcile,
  strokesFrame,
  validateEmbeddable,
} from "@/lib/studio/board";
import { fromTutor } from "@/lib/studio/moderation";
import { type BoardPage, FIRST_PAGE_ID } from "@/lib/studio/pages";

import { BoardPages, type Rail } from "./BoardPages";
import { BoardScroll } from "./BoardScroll";
import { boardSaver, keptElements, keptPages } from "./save-board";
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
  const mod = await import("@excalidraw/excalidraw");
  const Canvas = mod.Excalidraw as unknown as ComponentType<Record<string, unknown> & { children?: ReactNode }>;
  /**
   * Our own menu, so Excalidraw's GitHub / "Follow us" / Discord links and
   * its theme switch never appear inside a lesson. Nor does its background
   * colour: that changed the tutor's screen alone, and white ink on their
   * dark page was white ink on the class's white one.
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
const UI_OPTIONS = {
  canvasActions: {
    // Nobody signs in to Excalidraw's cloud from inside a lesson, and
    // "Save to..." offers exactly that.
    saveToActiveFile: false,
    loadScene: false,
    toggleTheme: false,
    changeViewBackgroundColor: false,
    export: { saveFileToDisk: true },
  },
  // Pictures travel as files, which this board does not send or save: a
  // pasted image showed blank for the class and was missing from the record.
  tools: { image: false },
};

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
 * undo it, and page 1's strokes landed on page 2 for the whole class.
 */
type BoardApi = ViewApi & {
  updateScene: (scene: { elements: readonly BoardElement[]; appState?: Camera; captureUpdate: "NEVER" }) => void;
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
  /** Full screen for the stage the board sits on, owned by the classroom. */
  fullscreen?: { on: boolean; toggle: () => void };
  /** Filled with "save the board now", which End class awaits. */
  flushRef?: MutableRefObject<(() => Promise<void>) | null>;
};

/**
 * Put strokes on the wire, to the room or to a few people in it. Returns
 * their size, which paces the next send.
 *
 * Reliable, not lossy. A dropped stroke is permanent and silent: the person
 * who drew it watches it vanish and has no way to know why.
 */
function send(room: Room, elements: readonly BoardElement[], page: string, to?: string[]): number {
  // LiveKit logs a send it refuses, whatever catches it.
  if (room.state !== ConnectionState.Connected) return 0;
  const frame = strokesFrame(elements, page);
  const bytes = new TextEncoder().encode(frame);
  const options = { topic: BOARD_TOPIC, ...(to ? { destinationIdentities: to } : {}) };
  const sending: Promise<unknown> =
    bytes.byteLength <= MAX_MESSAGE_BYTES
      ? room.localParticipant.publishData(bytes, { reliable: true, ...options })
      : room.localParticipant.sendText(frame, options);
  void sending.catch(() => undefined);
  return bytes.byteLength;
}

export function Board({ room, roomId, sessionId, canDraw, canPublish = false, fullscreen, flushRef }: Props) {
  const [api, setApi] = useState<BoardApi | null>(null);
  const onApi = useCallback((instance: unknown) => setApi(instance as BoardApi), []);

  /** Graph paper under the ink, the exercise-book feel. This screen only. */
  const [grid, setGrid] = useState(true);
  const [laser, setLaser] = useState(false);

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

  const strokesOn = useCallback(
    (page: string): readonly BoardElement[] =>
      page === openId.current
        ? (api?.getSceneElementsIncludingDeleted() ?? latest.current)
        : (store.current.get(page) ?? []),
    [api],
  );

  const rail = useRef<Rail | null>(null);
  const onTutorPage = useCallback((page: string) => rail.current?.open(page), []);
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
    const on = knownOn(openId.current);
    const diff = changedSince(latest.current, on);
    if (diff.length === 0) return;
    for (const element of diff) on.set(element.id, element.version);
    publishFrom.current = Date.now() + publishDelay(send(room, diff, openId.current));
  }, [room, knownOn]);

  // The last strokes go out with the board, or before it changes rooms.
  useEffect(
    () => () => {
      if (publishTimer.current) publish();
    },
    [publish],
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
      const fresh = merge(page, frame.elements);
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
        if (held.length > 0) send(room, held, page, [asker]);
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
  }, [room, api, canDraw, canPublish, trusts, merge, strokesOn, sendView, heard]);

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
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savedAt = useRef(0);

  /** Save the open page, if it changed since it was last saved. */
  const save = useCallback((final = false) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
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
      if (saveTimer.current) save(true);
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
        if (held.length > 0) send(room, held, page, without);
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
    (elements: readonly BoardElement[], state: BoardView & { activeTool?: { type: string } }) => {
      latest.current = elements;
      paintBars.current?.(elements, state);
      onCamera(state);
      if (!canDraw) return;
      setLaser(state.activeTool?.type === "laser");
      // The first change goes now, and the last is never left behind by a timer that was not set.
      if (!publishTimer.current) {
        const wait = publishFrom.current - Date.now();
        if (wait <= 0) publish();
        else publishTimer.current = setTimeout(publish, wait);
      }
      // Saved at once if the last save is half a minute old, else when it will be.
      if (!saveTimer.current) {
        const wait = savedAt.current + SNAPSHOT_INTERVAL_MS - Date.now();
        if (wait <= 0) save();
        else saveTimer.current = setTimeout(save, wait);
      }
    },
    [canDraw, onCamera, publish, save],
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
      if (saveTimer.current) save(true);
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
      api.updateScene({
        elements: shown,
        appState: camera ?? { scrollX: 0, scrollY: 0, zoom: api.getAppState().zoom },
        captureUpdate: "NEVER",
      });
      if (!camera && shown.some((element) => !element.isDeleted)) api.scrollToContent(undefined, FIT);
      // Or Undo would bring the last page's strokes onto this one.
      api.history.clear();
      turned(own);
      if (canDraw) publish();
    },
    [api, canDraw, publish, save, strokesOn, turned],
  );

  /** What the page rail reads when a page is left or saved as a template. */
  const getElements = useCallback(() => strokesOn(openId.current), [strokesOn]);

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
        trusts={trusts}
        railRef={rail}
        tools={
          <>
            {canDraw && (
              <button
                type="button"
                onClick={() => api?.setActiveTool({ type: laser ? "freedraw" : "laser" })}
                aria-label="Laser pointer"
                aria-pressed={laser}
                title={laser ? "Back to the pen" : "Laser pointer: point without drawing (K)"}
                className={tool}
                style={
                  laser
                    ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
                    : toolStyle
                }
              >
                <Pointer aria-hidden size={16} />
                <span className="hidden xl:inline">Laser</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setGrid((on) => !on)}
              aria-label="Grid"
              aria-pressed={grid}
              title={grid ? "Plain paper" : "Graph paper"}
              className={tool}
              style={toolStyle}
            >
              <Grid3x3 aria-hidden size={16} />
              <span className="hidden xl:inline">Grid</span>
            </button>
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
        // Excalidraw lists its "collaborators" once the tutor's pointer is one; a class knows who is in it.
        className="relative min-h-0 flex-1 overflow-hidden rounded-[var(--ac-radius)] border [&_.UserList-Wrapper]:hidden! [&_.UserList]:hidden!"
        style={{ borderColor: "var(--ac-line)" }}
        onPointerDownCapture={view.touched}
        onPointerMoveCapture={(event) => {
          if (event.buttons) view.touched();
        }}
        onWheelCapture={view.touched}
        onKeyDownCapture={view.touched}
      >
        <Excalidraw
          excalidrawAPI={onApi}
          onChange={onChange}
          onPointerUpdate={canDraw ? view.onPointerUpdate : undefined}
          viewModeEnabled={!canDraw}
          gridModeEnabled={grid}
          validateEmbeddable={validateEmbeddable}
          UIOptions={UI_OPTIONS}
        />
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
