"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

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
  type BoardView,
  MAX_MESSAGE_BYTES,
  PUBLISH_EVERY_MS,
  SNAPSHOT_INTERVAL_MS,
  boardSignature,
  changedSince,
  erased,
  forSnapshot,
  mayModerate,
  outsideView,
  packFrames,
  parseBoardFrame,
  reconcile,
  validateEmbeddable,
  versionsOf,
} from "@/lib/studio/board";
import { type BoardPage, FIRST_PAGE_ID } from "@/lib/studio/pages";

import { latestBoardAction, snapshotBoardAction } from "./actions";
import { BoardPages } from "./BoardPages";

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

const Excalidraw = dynamic(
  async () => {
    // Fonts from this origin (scripts/copy-excalidraw-fonts.mjs puts them there);
    // esm.sh is only Excalidraw's fallback (see the CSP in next.config.ts). Set before the import.
    (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
    return (await import("@excalidraw/excalidraw")).Excalidraw;
  },
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center">
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Opening the board…
        </p>
      </div>
    ),
  },
);

/**
 * The slice of Excalidraw's imperative API this component uses.
 *
 * Declared here rather than imported: `@excalidraw/excalidraw`'s own
 * `ExcalidrawImperativeAPI` type pulls its whole element type graph into every
 * file that mentions it, and this component needs exactly two methods. A
 * narrow local type also means a breaking change upstream surfaces as a type
 * error here instead of silently widening.
 */
type BoardApi = {
  updateScene: (scene: { elements: readonly BoardElement[] }) => void;
  getSceneElements: () => readonly BoardElement[];
  getAppState: () => BoardView;
  scrollToContent: (target?: undefined, opts?: { fitToViewport?: boolean; viewportZoomFactor?: number }) => void;
};

type Props = {
  room: Room;
  roomId: string;
  /** An observer may read the board but never write to it. */
  canDraw: boolean;
  /**
   * May this seat send anything at all? A view-only student can: they answer a
   * reloading tutor's catch-up with the board they are holding. An invisible
   * observer cannot, and their token would refuse it anyway.
   */
  canPublish?: boolean;
};

/** How long the room gets to answer a catch-up before the saved board is used. */
const RESTORE_AFTER_MS = 2_000;

const RESTORED = "This is the last saved copy of the board. If you were on a later page, it is shown here on this one.";

/** Said to the drawer when something they drew cannot travel live. */
const TOO_BIG =
  "Part of what you drew is too large to send live, so the class cannot see it. Redraw it in shorter strokes.";

export function Board({ room, roomId, canDraw, canPublish = false }: Props) {
  const [api, setApi] = useState<BoardApi | null>(null);

  /**
   * The strokes on the open page, lifted so the page rail can read them.
   *
   * The rail lives HERE rather than in `Classroom.tsx` because this is the
   * only component holding Excalidraw's imperative API — switching a page has
   * to call `updateScene`, and saving a template has to call
   * `getSceneElements`. Hoisting the rail to the classroom would mean passing
   * that API up through a prop and back down, which is two more places for the
   * open page and the drawn strokes to disagree.
   */
  const [elements, setElements] = useState<readonly BoardElement[]>([]);

  /**
   * What the room has been told, when an operator reached into the lesson.
   *
   * Nobody watches their board empty itself and is left guessing. The sentence
   * is `roomNoticeFor`'s, written for the people in the room — never the
   * operator's own reason, which may name a safeguarding concern or a
   * suspicion that is not yet a fact and is kept to the audit trail.
   */
  const [notice, setNotice] = useState<string | null>(null);

  /** Versions we have already broadcast, so we send diffs rather than the scene. */
  const sent = useRef<Map<string, number>>(new Map());
  /** Set while applying a remote update, so it does not echo straight back out. */
  const applying = useRef(false);
  const lastSnapshot = useRef(0);

  /** The scene as `onChange` last handed it over, for the throttled sends. */
  const latest = useRef<readonly BoardElement[]>([]);
  const publishTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastPublish = useRef(0);
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** `boardSignature` of the board as last saved. "" is an empty board, never saved. */
  const saved = useRef("");

  /**
   * The page on the canvas, and every other page's strokes.
   *
   * Every frame names its page, so a stroke drawn on page 2 lands on page 2
   * here whatever this screen has open — it used to land on top of page 1.
   * The open page's strokes are the canvas; the rest wait here, with what was
   * already sent or received for each, so opening a page re-sends nothing.
   */
  const openId = useRef(FIRST_PAGE_ID);
  const store = useRef(new Map<string, readonly BoardElement[]>());
  const sentByPage = useRef(new Map<string, Map<string, number>>());

  const encoder = useRef(new TextEncoder());
  const decoder = useRef(new TextDecoder());

  /* ---------------------------------------------------------------- receive */

  useEffect(() => {
    /**
     * `participant` is LiveKit's own record of who sent this, resolved from
     * the packet's sender identity — never anything inside the payload. It is
     * `undefined` for a frame injected through the server SDK, which is what
     * lets the two moderation kinds below be told apart from a forgery.
     */
    const onData = (
      payload: Uint8Array,
      participant: { identity: string } | undefined,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic !== BOARD_TOPIC || !api) return;
      let body: unknown;
      try {
        body = JSON.parse(decoder.current.decode(payload));
      } catch {
        // A malformed packet is dropped, never thrown: one bad frame must not
        // take the board down for the rest of the lesson.
        return;
      }

      const frame = parseBoardFrame(body);
      if (!frame) return;

      /**
       * An operator has cleared the board, or has something to tell the room.
       *
       * Only the server may send either, and `mayModerate` is handed LiveKit's
       * own record of the sender to decide it — see the rule there for what a
       * participant-sent erase would be.
       */
      if (frame.kind === "erase" || frame.kind === "notice") {
        if (!mayModerate(participant)) return;
        if (frame.notice) setNotice(frame.notice);
        if (frame.kind === "notice") return;

        /**
         * Deliberately NOT wrapped in `applying`, unlike every other scene
         * write in this file.
         *
         * The tombstones SHOULD go back out through the ordinary diff path.
         * The server's frame only reaches browsers that are connected with
         * the board open, and that gossip is what clears a peer it missed.
         * The echo it would otherwise start is stopped at the far end, where
         * the merge raises `applying` as it does for any other update — and
         * `erased` is idempotent, so a tombstone that comes back changes
         * nothing.
         *
         * `setElements` is not called here either: `updateScene` fires
         * `onChange`, which lifts the cleared scene for the page rail and
         * publishes the diff. One path, not two that can disagree.
         *
         * Every page is cleared, not only the open one: the others are
         * tombstoned where they wait, so opening one later cannot bring the
         * erased strokes back.
         */
        for (const [page, kept] of store.current) store.current.set(page, erased(kept));
        api.updateScene({ elements: erased(api.getSceneElements()) });
        return;
      }

      /**
       * Somebody arrived and has nothing. Send them the scene.
       *
       * This is the half of the protocol that was missing. `onChange` only
       * ever published `changedSince(elements, sent.current)` — a diff against
       * what THIS peer last sent — so strokes already on the tutor's board
       * were never re-sent to anybody. A student who opened the Board after
       * the first stroke saw a blank canvas and stayed blank for the lesson,
       * and neither person was told their boards differed.
       *
       * Answered by anyone who may send and actually has something — the
       * view-only student included. Only drawers used to answer, so a tutor
       * who reloaded came back to a blank board while the student was still
       * looking at all of it. A peer with an empty board stays quiet rather
       * than replying with nothing, which would look like an answer.
       *
       * Every page goes, each tagged with its own id, and only to whoever
       * asked: the rest of the room already has it.
       */
      if (frame.kind === "catch-up") {
        const asker = participant?.identity;
        if (!asker || !(canDraw || canPublish)) return;
        const pages: Array<[string, readonly BoardElement[]]> = [
          [openId.current, api.getSceneElements()],
          ...[...store.current].map(([page, kept]): [string, readonly BoardElement[]] => [page, forSnapshot(kept)]),
        ];

        /**
         * Packed into frames, because a real diagram is far larger than one.
         *
         * `MAX_MESSAGE_BYTES` is 14,000 and a worked physics page passes it
         * easily. Splitting is safe precisely because `reconcile` merges per
         * element and is order-independent. Packed by size rather than by a
         * fixed count, so one long stroke costs only itself, not the 39
         * elements that happened to share its batch.
         *
         * `sent.current` is deliberately NOT advanced here: these are not this
         * peer's new edits, and advancing it would stop their next real diff
         * going out.
         */
        // Not while the connection is down (LiveKit logs a refused send itself): the asker asks again.
        if (room.state !== ConnectionState.Connected) return;
        for (const [page, scene] of pages) {
          for (const packet of packFrames(scene, MAX_MESSAGE_BYTES, page).frames) {
            void room.localParticipant.publishData(encoder.current.encode(packet), {
              reliable: true,
              topic: BOARD_TOPIC,
              destinationIdentities: [asker],
            }).catch(() => undefined);
          }
        }
        return;
      }

      const incoming = frame.elements;

      // Another page's strokes wait with that page, never drawn over this one.
      const page = frame.page ?? openId.current;
      if (page !== openId.current) {
        store.current.set(page, reconcile(store.current.get(page) ?? [], incoming));
        const known = sentByPage.current.get(page) ?? new Map<string, number>();
        for (const element of incoming) known.set(element.id, element.version);
        sentByPage.current.set(page, known);
        return;
      }

      /**
       * `applying` stops the echo.
       *
       * `updateScene` fires `onChange`, which would re-broadcast what we just
       * received straight back to the sender, who would merge it and fire
       * their own `onChange`. That is an infinite loop that saturates the data
       * channel within a second or two.
       */
      applying.current = true;
      const merged = reconcile(api.getSceneElements(), incoming);
      api.updateScene({ elements: merged });
      // Remote versions count as "sent": we must not echo them back out as
      // though they were our own edits.
      for (const element of incoming) sent.current.set(element.id, element.version);
      applying.current = false;
      // A seat that only watches follows the work: when a stroke lands past the
      // edge of this screen (a phone sees a third of a laptop's width), show the
      // whole board. Strokes inside the view leave a student's own pan alone.
      if (!canDraw && outsideView(incoming, api.getAppState())) {
        api.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9 });
      }
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, api, canDraw, canPublish]);

  /* ------------------------------------------------------------------- send */

  /** Send what changed since the last send. Runs at most every `PUBLISH_EVERY_MS`. */
  const publish = useCallback(() => {
    clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    lastPublish.current = Date.now();

    // Held while the connection is down, and not counted as sent, so it goes out with the next diff.
    if (room.state !== ConnectionState.Connected) return;
    const diff = changedSince(latest.current, sent.current);
    if (diff.length === 0) return;
    const { frames, oversized } = packFrames(diff, MAX_MESSAGE_BYTES, openId.current);
    for (const frame of frames) {
      /**
       * Reliable, not lossy.
       *
       * A dropped stroke is permanent and silent — the person who drew it
       * watches it vanish and has no way to know why. Board updates are
       * small and infrequent next to the media streams, so reliability is
       * cheap here in a way it would not be for video.
       */
      void room.localParticipant.publishData(encoder.current.encode(frame), {
        reliable: true,
        topic: BOARD_TOPIC,
      }).catch(() => undefined);
    }
    // All of it counts as sent, an element too big for any frame included:
    // left unsent, it would ride in every later diff and hold the rest back.
    // The saved board still has it, and the drawer is told.
    sent.current = versionsOf(latest.current);
    if (oversized.length > 0) setNotice(TOO_BIG);
  }, [room]);

  /**
   * Ask the room for whatever is already drawn.
   *
   * Fires once, as soon as Excalidraw hands back its API — which is exactly
   * the moment this peer becomes able to show anything, and therefore the
   * moment it needs the scene. Before this, the board was diff-only: a peer
   * who mounted late had no way to learn what already existed, and never
   * would, because the sender's `sent` map had already recorded those
   * elements as published.
   *
   * Deliberately NOT gated on `canDraw`. A read-only observer needs to see the
   * lesson just as much as a student does — more, since they cannot ask.
   */
  const asked = useRef(false);
  useEffect(() => {
    if (!api || asked.current) return;
    asked.current = true;
    // A page opened before the canvas existed (a template dropped in while it
    // loaded) goes on now, and out to the room if this seat draws.
    const early = store.current.get(openId.current);
    if (early && early.length > 0) {
      store.current.delete(openId.current);
      applying.current = true;
      api.updateScene({ elements: early });
      applying.current = false;
      if (canDraw) publish();
    }
  }, [api, room, canDraw, publish]);

  // The ask itself, once the room is up: sent while it is still connecting, it is refused and lost.
  const askedRoom = useRef(false);
  useEffect(() => {
    if (!api || askedRoom.current) return;
    const ask = () => {
      if (askedRoom.current || room.state !== ConnectionState.Connected) return;
      askedRoom.current = true;
      void room.localParticipant.publishData(
        encoder.current.encode(JSON.stringify({ catchUp: true })),
        { reliable: true, topic: BOARD_TOPIC },
      ).catch(() => undefined);
    };
    ask();
    room.on(RoomEvent.Connected, ask);
    return () => {
      room.off(RoomEvent.Connected, ask);
    };
  }, [api, room]);

  /**
   * Nobody answered, and this is the drawer: a reload with no other seat
   * holding the board. Put the newest saved still back.
   *
   * Only onto an untouched first page, checked again after the read, so it can
   * never lay an old copy over strokes that arrived or were drawn meanwhile.
   *
   * ponytail: a still does not record its page, so only that one board comes
   * back, on page 1. Store the page id in the payload to rebuild the rail.
   */
  useEffect(() => {
    if (!api || !canDraw) return;
    let live = true;
    const untouched = () =>
      openId.current === FIRST_PAGE_ID &&
      store.current.size === 0 &&
      latest.current.length === 0 &&
      api.getSceneElements().length === 0;
    const timer = setTimeout(async () => {
      if (!untouched()) return;
      let kept;
      try {
        kept = parseBoardFrame(await latestBoardAction({ roomId }));
      } catch {
        return;
      }
      if (!live || kept?.kind !== "elements" || !untouched()) return;
      applying.current = true;
      api.updateScene({ elements: kept.elements });
      applying.current = false;
      latest.current = kept.elements;
      setElements(kept.elements);
      // Already saved: restoring is not a change to record again.
      saved.current = boardSignature(kept.elements);
      publish();
      setNotice(RESTORED);
    }, RESTORE_AFTER_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, canDraw, roomId, publish]);

  /**
   * Save the board, if it changed since the last save.
   *
   * Evidence that the lesson happened and what was taught — the event stream
   * is what §5.7.8 puts in place of recording. Not a copy every thirty seconds
   * of a board nobody touched: a scroll or a selection changes no signature.
   */
  const saveSnapshot = useCallback(() => {
    clearTimeout(snapshotTimer.current);
    snapshotTimer.current = undefined;

    const signature = boardSignature(latest.current);
    if (signature === saved.current) return;
    saved.current = signature;
    lastSnapshot.current = Date.now();
    void snapshotBoardAction({ roomId, elements: forSnapshot(latest.current) });
  }, [roomId]);

  const onChange = useCallback(
    (elements: readonly BoardElement[]) => {
      // Lifted on EVERY change, including a remote one being applied: the page
      // rail stores what is on the board when a page is switched, and a page
      // switched straight after the other person drew must keep their strokes.
      setElements(elements);
      // Everybody's, tombstones included: it is what a page keeps when left.
      latest.current = elements;

      if (!canDraw) return;
      if (applying.current) return;

      /**
       * Both throttled, leading edge and trailing: the first change goes now,
       * and the last one is never left behind by a timer that was not set.
       */
      if (!publishTimer.current) {
        const wait = PUBLISH_EVERY_MS - (Date.now() - lastPublish.current);
        if (wait <= 0) publish();
        else publishTimer.current = setTimeout(publish, wait);
      }
      if (!snapshotTimer.current) {
        const wait = SNAPSHOT_INTERVAL_MS - (Date.now() - lastSnapshot.current);
        if (wait <= 0) saveSnapshot();
        else snapshotTimer.current = setTimeout(saveSnapshot, wait);
      }
    },
    [canDraw, publish, saveSnapshot],
  );

  /**
   * Whatever is still waiting on a timer goes when the board does — closed, or
   * hidden behind another tab or app, which is often the last moment a phone
   * or a laptop lid gives a page to run.
   */
  useEffect(() => {
    const flush = () => {
      if (publishTimer.current) publish();
      if (snapshotTimer.current) saveSnapshot();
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
    };
  }, [publish, saveSnapshot]);

  /**
   * Open a page: keep the one being left, put this one's strokes on the canvas.
   *
   * What is shown is the rail's copy merged with everything that arrived for
   * the page while it was closed. `applying` keeps the switch itself from
   * reading as an edit; then only strokes this page holds that never went out
   * — a template just dropped in — are sent, tagged with the page, so the
   * class sees the template without being sent the page again.
   */
  const openPage = useCallback(
    (page: BoardPage) => {
      const leaving = openId.current;
      if (page.id === leaving) return;
      // The last stroke on the page being left goes out first, to that page.
      if (publishTimer.current) publish();
      store.current.set(leaving, latest.current);
      sentByPage.current.set(leaving, sent.current);

      openId.current = page.id;
      const shown = reconcile(page.elements, store.current.get(page.id) ?? []);
      store.current.delete(page.id);
      sent.current = sentByPage.current.get(page.id) ?? new Map();
      sentByPage.current.delete(page.id);
      latest.current = shown;
      if (!api) {
        // No canvas yet: it goes on when the canvas arrives (the effect above).
        store.current.set(page.id, shown);
        return;
      }
      applying.current = true;
      api.updateScene({ elements: shown });
      applying.current = false;
      setElements(shown);
      if (canDraw) publish();
    },
    [api, canDraw, publish],
  );

  return (
    <div className="studio-board-frame flex h-full w-full min-w-0 flex-col gap-2 overflow-hidden">
      {notice && (
        /**
         * `role="status"` rather than `alert`: it is announced without
         * stealing focus from whatever the tutor is in the middle of saying
         * or drawing. Dismissible because the sentence is about a moment, and
         * a banner that cannot be closed eats the board for the rest of the
         * hour.
         */
        <div
          role="status"
          className="flex items-start gap-2 rounded-[var(--ac-radius-sm)] border p-2 text-[length:var(--ac-text-sm)]"
          style={{
            borderColor: "var(--ac-warn)",
            background: "var(--ac-warn-50)",
            color: "var(--ac-ink)",
          }}
        >
          <p className="min-w-0 flex-1">{notice}</p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded-[var(--ac-radius-sm)] px-2 font-semibold"
            style={{ color: "var(--ac-ink)", minHeight: 44, minWidth: 44 }}
          >
            Dismiss
          </button>
        </div>
      )}

      <BoardPages
        room={room}
        roomId={roomId}
        canEdit={canDraw}
        canPublish={canDraw || canPublish}
        elements={elements}
        onOpenPage={openPage}
      />
      <div className="min-h-0 flex-1">
      <Excalidraw
        excalidrawAPI={((instance: unknown) => setApi(instance as BoardApi)) as never}
        onChange={onChange as never}
        viewModeEnabled={!canDraw}
        validateEmbeddable={validateEmbeddable}
        UIOptions={{
          canvasActions: {
            // Nobody signs in to Excalidraw's cloud from inside a lesson, and
            // "Save to..." offers exactly that.
            saveToActiveFile: false,
            loadScene: false,
            export: { saveFileToDisk: true },
          },
        }}
      />
      </div>
    </div>
  );
}
