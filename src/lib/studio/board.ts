/**
 * The board's sync rules — pure, and deliberately not importing Excalidraw.
 *
 * ## Why not Yjs, which §5.7.3 chose
 *
 * The plan picked a CRDT for two stated reasons: *"a dropped packet on a
 * student's phone must not lose a stroke, and a reconnect must merge rather
 * than clobber"*. Both are requirements about behaviour, not about a library,
 * and §5.7.3 explicitly left the transport open — *"Weigh in Phase 11 design:
 * run board sync over LiveKit's own data channels and drop the second realtime
 * service entirely… Decide with a prototype."*
 *
 * Excalidraw already carries per-element `version` and `versionNonce` for
 * exactly this, and its own collaborative editor reconciles on them rather
 * than on a CRDT. Using that instead of a Yjs↔Excalidraw bridge means:
 *
 *   - **no second realtime service.** y-websocket holds document state in
 *     memory, cannot scale out without Redis pub/sub between instances, and is
 *     one more thing to deploy, monitor and page somebody about. The LiveKit
 *     room already exists and already has a data channel.
 *   - **no bridge to get wrong.** Mapping Excalidraw's element array onto a
 *     Yjs document is the fiddly part of every integration that attempts it,
 *     and a bug there loses strokes silently.
 *
 * What we give up is Yjs's free persistence and offline merge. Persistence is
 * replaced by `board.snapshot` rows in `StudioEvent` — which the schema
 * already names — and offline merge does not apply: this is a 60-minute
 * lesson with both people present, not a document edited for weeks.
 *
 * ## The rule
 *
 * Last-writer-wins **per element**, decided by `version`, with `versionNonce`
 * as the tie-break. Per element, not per scene: two people drawing at once
 * must both keep their strokes, and a whole-scene LWW is what makes a
 * student's line vanish the instant the tutor draws.
 */

import { isBoardFileSrc } from "./board-files";

export type BoardElement = {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  [key: string]: unknown;
};

/**
 * Which of two versions of one element wins.
 *
 * Higher `version` wins. On a tie — genuinely possible, because two clients
 * editing from the same base both produce version n+1 — the higher
 * `versionNonce` wins. The nonce is random, so the choice is arbitrary, and
 * arbitrary is the point: both peers must reach the SAME arbitrary answer or
 * the boards diverge and never reconverge.
 */
export function winner(mine: BoardElement, theirs: BoardElement): BoardElement {
  if (theirs.version > mine.version) return theirs;
  if (mine.version > theirs.version) return mine;
  return theirs.versionNonce > mine.versionNonce ? theirs : mine;
}

/**
 * Merge an incoming set of elements into the local scene.
 *
 * Returns a new array; never mutates either input. Ordered by the place each
 * element carries (`index`), which is the order on the screen it was drawn on.
 * Appended instead, a label typed inside a box or a shape sent to the back sat
 * out of order here; Excalidraw re-numbers what is out of order and counts
 * that as an edit, and the tutor's next change, carrying the same version, was
 * then lost on a coin toss. Elements without a place keep the local order.
 *
 * An erased element arrives as its id and version alone (`compact`), so it is
 * laid over the copy held here, and one that was never here is left out: the
 * canvas cannot hold an element with no shape.
 */
export function reconcile(
  local: readonly BoardElement[],
  incoming: readonly BoardElement[],
): BoardElement[] {
  const byId = new Map<string, BoardElement>();
  for (const element of local) byId.set(element.id, element);

  const appended = new Set<string>();
  for (const element of incoming) {
    const mine = byId.get(element.id);
    if (!mine) {
      if (element.isDeleted) continue;
      byId.set(element.id, element);
      appended.add(element.id);
      continue;
    }
    if (winner(mine, element) === element) byId.set(element.id, element.isDeleted ? { ...mine, ...element } : element);
  }

  const merged = [...local.map((element) => byId.get(element.id)!), ...[...appended].map((id) => byId.get(id)!)];
  if (!merged.every((element) => typeof element.index === "string")) return merged;
  const place = (element: BoardElement) => element.index as string;
  // By code unit, as Excalidraw compares them; `localeCompare` would disagree.
  return merged.sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : a.id < b.id ? -1 : 1));
}

/**
 * What changed locally since the last broadcast.
 *
 * Only elements whose version moved. Broadcasting the whole scene on every
 * pointer move is what turns a 200-element diagram into kilobytes per frame
 * and saturates the data channel on a phone — the constraint §5.7.1 says the
 * whole architecture turns on.
 */
export function changedSince(
  current: readonly BoardElement[],
  lastSeen: ReadonlyMap<string, number>,
): BoardElement[] {
  return current.filter((element) => (lastSeen.get(element.id) ?? -1) < element.version);
}

/**
 * What the board holds, as one comparable string: every element's id and
 * version, deleted ones included.
 *
 * Excalidraw bumps `version` on every edit, so two equal signatures are the
 * same board, and a scroll, a zoom or a selection — which fire `onChange` all
 * lesson — changes nothing here. Deleted elements count because deleting is a
 * change: an erased board must be saved as erased.
 */
export function boardSignature(elements: readonly BoardElement[]): string {
  return elements.map((element) => `${element.id}:${element.version}`).join(",");
}

const hundredth = (value: unknown) => (typeof value === "number" ? Math.round(value * 100) / 100 : value);
/** One point as it is sent and saved. Shared with a stroke's new points, so they round the same. */
const roundPoint = (point: unknown) => (Array.isArray(point) ? point.map(hundredth) : point);

/**
 * The element as it is sent and saved, without what nobody will see.
 *
 * A pointer reports `120.4000244140625`: seventeen characters for a position
 * nobody can see past the second decimal. Rounded, a handwritten page is half
 * the size — 1,044 KB became 520 KB — which is half the wire for every stroke.
 *
 * A dot is left alone: Excalidraw stores it as two points a ten-thousandth of
 * a pixel apart, and rounding would put one on top of the other.
 *
 * An erased one is only who it was and which edit erased it. Sent whole, wiping
 * a full page pushed half a megabyte of strokes nobody could see any more.
 */
export function compact(element: BoardElement): BoardElement {
  const { id, version, versionNonce, isDeleted, points, pressures } = element;
  if (isDeleted) return { id, version, versionNonce, isDeleted };
  if (!Array.isArray(points) || points.length <= 2) return element;
  return {
    ...element,
    points: points.map(roundPoint),
    ...(Array.isArray(pressures) ? { pressures: pressures.map(hundredth) } : {}),
  };
}

/**
 * Elements worth persisting in a snapshot.
 *
 * Deleted elements are dropped: Excalidraw keeps them with `isDeleted` so that
 * an undo can bring them back within a session, but a snapshot is the record
 * of what the lesson produced, and carrying every erased stroke makes it grow
 * without bound over an hour of teaching.
 */
export function forSnapshot(elements: readonly BoardElement[]): BoardElement[] {
  return elements.filter((element) => !element.isDeleted);
}

/**
 * How often, at most, to save the board — and only when it changed since the
 * last save (`boardSignature`).
 *
 * Thirty seconds. The board is not a recording — §5.7.8 — it is evidence that
 * a lesson happened and what was taught, which is what the event stream
 * replaces recording with. A per-stroke history would be a recording by
 * another name, and would also be the largest table in the database inside a
 * month.
 */
export const SNAPSHOT_INTERVAL_MS = 30_000;

/**
 * The largest single data-channel message we will send.
 *
 * LiveKit's reliable data channel fragments above roughly this, which would
 * stall the channel the lesson's own signalling shares. Strokes past it go as
 * a text stream instead, which LiveKit zips, cuts up and puts back together.
 */
export const MAX_MESSAGE_BYTES = 14_000;

/**
 * The fastest the board publishes a drawer's changes: 20 frames a second.
 *
 * Excalidraw fires `onChange` on every pointer move, and each one re-sent the
 * whole stroke being drawn — about 60 copies a second of a growing element,
 * billed as bandwidth to every viewer and merged on every student's phone.
 * Twenty still reads as live ink.
 */
export const PUBLISH_EVERY_MS = 50;

/**
 * How long to wait after sending `bytes` of whole elements before sending again.
 *
 * A stroke being drawn went whole each time, so a long one grew. At twenty a
 * second, fifteen seconds of shading was 2 Mbps on the same upload as the
 * tutor's voice. Forty bytes a millisecond holds the board to about a third of
 * one, and a second is the longest the class ever waits for ink. A frame of
 * new points alone waits `GROW_EVERY_MS` instead.
 */
export function publishDelay(bytes: number): number {
  return Math.min(1_000, Math.max(PUBLISH_EVERY_MS, bytes / 40));
}

/* -------------------------------------------------------------------------- */
/* A stroke still being drawn                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The fastest a frame of nothing but new points goes out: thirty a second.
 *
 * Sent whole, shading, a sketched curve or a line of cursive reached the class
 * three to ten times a second as it grew, and every phone parsed and merged
 * all of it each time. Its new points are a few hundred bytes, so they go as
 * often as a screen can show them.
 */
export const GROW_EVERY_MS = 33;

/**
 * What this screen last sent of a stroke still being drawn: enough to tell,
 * next time, that it has only grown since. `rest` is every field drawing it
 * further leaves alone, as one string.
 */
export type SentStroke = { version: number; points: number; pressures: number; rest: string };

/**
 * A stroke's new points, for a screen holding it at version `base` with `from`
 * points, with the fields Excalidraw changes alongside them. `v` is the
 * version they make it.
 */
export type Growth = {
  id: string;
  base: number;
  from: number;
  v: number;
  versionNonce: number;
  updated?: number;
  width: number;
  height: number;
  points: [number, number][];
  pressures?: number[];
};

/** What Excalidraw changes on a stroke as the pen moves (`mutateElement` in its freedraw pointer handler). */
const GROWING = new Set(["points", "pressures", "version", "versionNonce", "updated", "width", "height"]);

/**
 * What to remember of a stroke just sent, or null for one whose next change
 * must go whole.
 *
 * Read in Excalidraw 0.18's own pointer handlers: with the pen down, a
 * `freedraw` element only gains points, and pressures unless they are
 * simulated; its `x` and `y` stay where the pen went down. Lifting the pen
 * sets `lastCommittedPoint`, and may close a loop by moving the last point, so
 * a finished stroke always goes whole, and a screen that missed some of its
 * points has all of them then.
 *
 * Two points or fewer go whole once more: `compact` leaves those unrounded, and
 * rounded points added to them would not be the element a whole frame gives.
 */
export function sentStroke(element: BoardElement): SentStroke | null {
  const { type, isDeleted, lastCommittedPoint, points, pressures } = element;
  if (type !== "freedraw" || isDeleted || lastCommittedPoint != null || !Array.isArray(points) || points.length <= 2) {
    return null;
  }
  return {
    version: element.version,
    points: points.length,
    pressures: Array.isArray(pressures) ? pressures.length : 0,
    rest: JSON.stringify(Object.entries(element).filter(([key]) => !GROWING.has(key))),
  };
}

/**
 * What changed, split into strokes that have only grown since this screen
 * last sent them, as their new points rounded as `compact` rounds, and
 * everything else, whole: a new element, a finished stroke, an erase, a move,
 * a restyle.
 *
 * `sent` is brought up to date with what goes. `known` is the version the room
 * was last told, so a stroke some other screen has sent since goes whole.
 */
export function splitGrowth(
  changed: readonly BoardElement[],
  sent: Map<string, SentStroke>,
  known: ReadonlyMap<string, number>,
): { whole: BoardElement[]; grow: Growth[] } {
  const whole: BoardElement[] = [];
  const grow: Growth[] = [];
  for (const element of changed) {
    const was = sent.get(element.id);
    const now = sentStroke(element);
    if (now) sent.set(element.id, now);
    else sent.delete(element.id);
    if (
      !was ||
      !now ||
      known.get(element.id) !== was.version ||
      now.rest !== was.rest ||
      now.points <= was.points ||
      now.pressures < was.pressures
    ) {
      whole.push(element);
      continue;
    }
    const { id, version, versionNonce, updated, width, height } = element;
    const added = (element.points as unknown[]).slice(was.points).map(roundPoint) as Growth["points"];
    const pressed = now.pressures > was.pressures ? (element.pressures as unknown[]).slice(was.pressures) : [];
    grow.push({
      id,
      base: was.version,
      from: was.points,
      v: version,
      versionNonce,
      ...(typeof updated === "number" ? { updated } : {}),
      width: width as number,
      height: height as number,
      points: added,
      ...(pressed.length > 0 ? { pressures: pressed.map(hundredth) as number[] } : {}),
    });
  }
  return { whole, grow };
}

/**
 * A stroke with its new points on, or null when they do not follow on from
 * this copy: a screen that missed a frame, or arrived with the stroke half
 * drawn, waits for the whole of it instead.
 */
export function extend(copy: BoardElement, growth: Growth): BoardElement | null {
  const { points, pressures } = copy;
  if (copy.version !== growth.base || !Array.isArray(points) || points.length !== growth.from) return null;
  if (growth.pressures && !Array.isArray(pressures)) return null;
  const { v, versionNonce, updated, width, height } = growth;
  return {
    ...copy,
    version: v,
    versionNonce,
    ...(updated === undefined ? {} : { updated }),
    width,
    height,
    points: [...points, ...growth.points],
    ...(growth.pressures ? { pressures: [...(pressures as unknown[]), ...growth.pressures] } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* What crosses the wire                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The topic the board's frames travel on.
 *
 * Here rather than as a private constant in `Board.tsx`, because the board is
 * no longer only peer-to-peer: an operator erasing a board in `/admin/studio`
 * reaches the live clients by sending a frame into the room from the server
 * SDK. A second copy of this string in the action is exactly how an erase
 * stops arriving while nothing anywhere fails.
 */
export const BOARD_TOPIC = "board";

/**
 * The wire tags, kept private.
 *
 * Senders use the builders below and readers use `parseBoardFrame`, so the
 * spelling exists once. The dotted form matches `channel.ts`'s kinds.
 */
const ERASE = "board.erase";
const NOTICE = "board.notice";

/**
 * How much of a notice we are willing to render.
 *
 * It lands mid-lesson on what is often a thirteen-year-old's screen. The
 * server is the only legitimate sender, and `Board.tsx` enforces that, but a
 * cap costs one `slice` and means a forged frame cannot paste a wall of text
 * over a class either way.
 */
export const MAX_NOTICE_LENGTH = 300;

/**
 * A frame, once it has been read off the channel.
 *
 * `Board.tsx` used to sniff the shape inline — `catchUp === true` first, then
 * `Array.isArray` — carrying a comment that the order mattered, because a
 * catch-up request read as "not an element batch" is dropped in silence. A
 * third kind would have made that ordering a trap rather than a note, so the
 * classification lives here, where it is one function and can be tested
 * without a browser.
 */
export type BoardFrame =
  /** Somebody arrived with nothing and wants the scene. */
  | { kind: "catch-up" }
  /**
   * `page` is the page the strokes were drawn on. Absent from a bare array,
   * the shape before the board had pages: the receiver's open page. `grow` is
   * new points for strokes still being drawn.
   */
  | { kind: "elements"; elements: BoardElement[]; page?: string; grow?: Growth[] }
  /** Clear the board for everybody, with the sentence that says why. */
  | { kind: "erase"; notice: string | null }
  /** The sentence on its own — a mute, which must not touch the strokes. */
  | { kind: "notice"; notice: string };

function readNotice(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().slice(0, MAX_NOTICE_LENGTH);
  return text.length > 0 ? text : null;
}

/**
 * Enough of an element to merge safely.
 *
 * `reconcile` keys on `id` and decides on `version`; an entry without them
 * would be filed under `undefined` and compared against `NaN`, which is how a
 * crafted packet puts junk into somebody's scene. Only those two are
 * required: every real Excalidraw element carries far more, and demanding
 * more here would silently drop real strokes the day upstream renames a field.
 */
function isElement(value: unknown): value is BoardElement {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.version === "number" &&
    Number.isFinite(candidate.version) &&
    !isScriptedElement(candidate)
  );
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A stroke's new points, every number a number: a `NaN` in a point blanks the stroke it lands on. */
function isGrowth(value: unknown): value is Growth {
  if (!value || typeof value !== "object") return false;
  const { id, base, from, v, versionNonce, updated, width, height, points, pressures } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    [base, from, v, versionNonce, width, height].every(isNumber) &&
    (updated === undefined || isNumber(updated)) &&
    Array.isArray(points) &&
    points.length > 0 &&
    points.every(isPoint) &&
    (pressures === undefined || (Array.isArray(pressures) && pressures.every(isNumber)))
  );
}

/**
 * An element that runs somebody else's HTML.
 *
 * Excalidraw renders an `iframe` element's `customData.generationData.html` as
 * a `srcdoc` with `allow-scripts allow-forms allow-popups`, and no allowlist.
 * Nothing in this app draws one, so any that arrives, from a peer or out of a
 * saved board, is a phishing form or a beacon on a child's board, not a stroke.
 */
export function isScriptedElement(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "iframe");
}

/**
 * A picture, with the address of its file only if that is one of ours.
 *
 * Every screen in the class fetches `customData.src` with its own cookies, so
 * one pointing anywhere else, or climbing out of the board's own folder, is
 * dropped where it arrives (`isBoardFileSrc`). The picture itself stays, as
 * Excalidraw's placeholder, which is what it is until a real address comes.
 * Its `fileId`, `status`, `scale` and `crop` are Excalidraw's, and pass as
 * they are.
 */
function withSafeSrc(element: BoardElement): BoardElement {
  const data = element.customData as Record<string, unknown> | null | undefined;
  if (element.type !== "image" || !data || typeof data !== "object" || !("src" in data) || isBoardFileSrc(data.src)) {
    return element;
  }
  const customData = { ...data };
  delete customData.src;
  return { ...element, customData };
}

/**
 * The sites a board may embed, by hostname (`www.` ignored).
 *
 * Excalidraw's own default list also lets in X, Reddit, Giphy, StackBlitz,
 * val.town and others: pages that are not teaching material, on a board a
 * child is looking at, which any peer can put there. These are the tools a
 * lesson actually uses — video, a design, a Google doc, slide deck or sheet,
 * and the two maths canvases.
 */
const EMBED_HOSTS = new Set([
  "youtube.com",
  "m.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "vimeo.com",
  "player.vimeo.com",
  "figma.com",
  "embed.figma.com",
  "docs.google.com",
  "desmos.com",
  "geogebra.org",
]);

/**
 * Excalidraw's `validateEmbeddable`, for every board this app renders.
 *
 * Checked when a link is pasted and again whenever an embed is rendered —
 * including one that arrived from a peer or out of a saved board. HTTPS only.
 * Returns `false` rather than `undefined`, which Excalidraw would read as "use
 * my default list".
 */
export function validateEmbeddable(link: string): boolean {
  try {
    const url = new URL(link);
    return url.protocol === "https:" && EMBED_HOSTS.has(url.hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
}

/**
 * Read an incoming frame, or null for anything malformed.
 *
 * Nothing about the SENDER is read from the payload, for the reason
 * `channel.ts` gives at length: a field in the body is a claim, and the SFU's
 * own participant record is the fact. Who is allowed to send an erase is
 * decided at the receiver, from that record — not from anything in here.
 */
export function parseBoardFrame(raw: unknown): BoardFrame | null {
  /**
   * An element batch is an array, and an array is also an object, so it is
   * matched first. Junk entries are dropped one at a time rather than failing
   * the batch: every frame arrives from another browser, and losing a whole
   * packet of real strokes because one entry was malformed is the more
   * expensive of the two mistakes.
   */
  if (Array.isArray(raw)) {
    const elements = raw.filter(isElement).map(withSafeSrc);
    return elements.length > 0 ? { kind: "elements", elements } : null;
  }

  if (!raw || typeof raw !== "object") return null;
  const frame = raw as Record<string, unknown>;

  // A page's strokes. A frame naming no usable page is dropped rather than
  // guessed: filed under the open page, it is the page-2-on-page-1 bug.
  // A tab from before `grow` reads a frame of new points alone as nothing at
  // all, and has the stroke whole when the pen lifts.
  if (Array.isArray(frame.elements) || Array.isArray(frame.grow)) {
    const page = frame.page;
    if (typeof page !== "string" || page.length === 0 || page.length > 64) return null;
    const elements = Array.isArray(frame.elements) ? frame.elements.filter(isElement).map(withSafeSrc) : [];
    const grow = Array.isArray(frame.grow) ? frame.grow.filter(isGrowth) : [];
    if (elements.length === 0 && grow.length === 0) return null;
    return { kind: "elements", elements, page, ...(grow.length > 0 ? { grow } : {}) };
  }

  if (frame.catchUp === true) return { kind: "catch-up" };

  if (frame.kind === ERASE) return { kind: "erase", notice: readNotice(frame.notice) };

  if (frame.kind === NOTICE) {
    const notice = readNotice(frame.notice);
    // A notice with nothing to say is not a notice. Returning it would render
    // an empty banner over the board for the rest of the lesson.
    return notice ? { kind: "notice", notice } : null;
  }

  return null;
}

/**
 * Who may clear a board, or speak to the room in our name.
 *
 * Only the server, and that is checkable rather than hopeful. LiveKit resolves
 * `sender` from the packet's own participant identity, so a frame injected
 * through the server SDK arrives with none and a browser's always has one —
 * which is the whole reason the moderation frames ride a channel that
 * otherwise carries peer-to-peer strokes.
 *
 * It matters because every participant can publish data: the token grants
 * `canPublishData` alongside `canPublish`. Without this rule a student could
 * clear their tutor's board mid-lesson, or print "the IBGram team has ended
 * your class" on a thirteen-year-old's screen in our voice. An invisible
 * observer cannot send one either — `canPublish` is false for them, so the
 * SFU drops it before it reaches anybody.
 *
 * Takes the SFU's participant record, never anything from the payload. A
 * `from: "server"` field in the body is a claim, and a claim is what this
 * function exists to not believe.
 *
 * `identity` is the sender the SFU stamped on the packet itself, and it is not
 * optional in practice: somebody who sends an erase and leaves in the same
 * moment has no participant record by the time it arrives, and no record on
 * its own looks exactly like the server.
 */
export function mayModerate(sender: { identity?: string } | null | undefined, identity?: string): boolean {
  return !sender && !identity;
}

/**
 * Serialise strokes, with the page they are on: without it, page 2 was drawn
 * over page 1. New points for strokes still being drawn go as `grow`, and a
 * frame of nothing else has no `elements`, which an older tab ignores.
 */
export function strokesFrame(elements: readonly BoardElement[], page: string, grow: readonly Growth[] = []): string {
  return JSON.stringify({
    page,
    ...(elements.length > 0 || grow.length === 0 ? { elements: elements.map(compact) } : {}),
    ...(grow.length > 0 ? { grow } : {}),
  });
}

/** Serialise an erase. The only legitimate sender is the server. */
export function eraseFrame(notice: string): string {
  return JSON.stringify({ kind: ERASE, notice });
}

/** Serialise a notice on its own: the room is told, the strokes are untouched. */
export function noticeFrame(notice: string): string {
  return JSON.stringify({ kind: NOTICE, notice });
}

/**
 * Clear the board as an EDIT, not as an absence.
 *
 * Every element is tombstoned — `isDeleted`, one version up — rather than the
 * scene being replaced with `[]`. Three things follow, and all three are why
 * deleting the snapshot rows on its own did not erase anything:
 *
 *   - **it travels.** The tombstones leave through the ordinary diff path, so
 *     a peer the server's frame did not reach — a phone mid-reconnect, a board
 *     opened a minute later — still ends up clear.
 *   - **the next snapshot is honest.** `forSnapshot` already drops deleted
 *     elements, so the thirty-second write records an empty board instead of
 *     writing the erased strokes straight back into the rows the operator had
 *     just deleted.
 *   - **it survives a merge with a stale copy.** `[]` states nothing about any
 *     element, so a catch-up answer from a peer still holding the old scene
 *     simply restores it. A tombstone at version n+1 beats that copy at n.
 *
 * The nonce is deliberately left alone. Two peers tombstoning the same element
 * land on the same version AND the same nonce, so `winner` is stable; a fresh
 * random nonce would make the choice arbitrary for no gain, since both
 * candidates are deleted.
 */
export function erased(elements: readonly BoardElement[]): BoardElement[] {
  return elements.map((element) =>
    element.isDeleted ? element : { ...element, isDeleted: true, version: element.version + 1 },
  );
}

/** What one screen shows of the board, in Excalidraw's own `appState` terms. */
export type BoardView = { scrollX: number; scrollY: number; zoom: { value: number }; width: number; height: number };

/**
 * Does any live element reach past what this screen shows?
 *
 * A view-only seat cannot draw, and on a 360px phone it sees a third of the
 * tutor's width: a stroke drawn on the right half arrived and was never seen.
 * Linear and freehand elements are measured by their points, which can run
 * left of or above their `x`/`y`.
 */
export function outsideView(elements: readonly BoardElement[], view: BoardView): boolean {
  const zoom = view.zoom.value || 1;
  const left = -view.scrollX;
  const top = -view.scrollY;
  const right = left + view.width / zoom;
  const bottom = top + view.height / zoom;
  return elements.some((element) => {
    const x = Number(element.x);
    const y = Number(element.y);
    if (element.isDeleted || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const xs = [x, x + (Number(element.width) || 0)];
    const ys = [y, y + (Number(element.height) || 0)];
    for (const point of Array.isArray(element.points) ? element.points : []) {
      if (Array.isArray(point)) {
        xs.push(x + (Number(point[0]) || 0));
        ys.push(y + (Number(point[1]) || 0));
      }
    }
    return Math.min(...xs) < left || Math.min(...ys) < top || Math.max(...xs) > right || Math.max(...ys) > bottom;
  });
}

/* -------------------------------------------------------------------------- */
/* Seeing what the tutor sees                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Where the tutor is looking, and where anybody is pointing, on a topic of its own.
 *
 * Neither is a stroke: nothing merges it, saves it or answers a catch-up with
 * it, and a pointer frame that goes missing is replaced by the next one 50 ms
 * later.
 */
export const VIEW_TOPIC = "board.view";

/**
 * The part of a page on the tutor's screen, in the board's own coordinates.
 *
 * `tab` and `seq` say which of the tutor's tabs sent it and in what order:
 * frames sent while the camera moves are lossy, and a late one would drag a
 * student back to where the tutor was a moment ago.
 */
export type TutorView = {
  page: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zoom: number;
  tab?: string;
  seq?: number;
};

/**
 * Somebody's pointer on a page: the tutor's always, anybody else's only as a
 * laser. `pts` is every point since their last frame, oldest first and ending
 * at `x`, `y`, so the motion can be played back rather than jumping 50 ms at a time.
 */
export type BoardPointer = { page: string; x: number; y: number; laser: boolean; down: boolean; pts: [number, number][] };

export type ViewFrame = { view: TutorView } | { pointer: BoardPointer };

/** The most points one pointer frame carries: 50 ms of a fast pen, and still a small packet. */
export const MAX_POINTER_SAMPLES = 16;

const isPoint = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((part) => Number.isFinite(part));

/** Read a frame off `VIEW_TOPIC`, or null. A `NaN` in here would blank a student's canvas. */
export function parseViewFrame(raw: unknown): ViewFrame | null {
  const { view, pointer } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const body = (view ?? pointer) as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object") return null;
  const { page, x, y } = body;
  if (typeof page !== "string" || !page || page.length > 64) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (!view) {
    // A frame from before points were sent is one point.
    const { pts = [[x, y]] } = body;
    if (!Array.isArray(pts) || pts.length === 0 || pts.length > MAX_POINTER_SAMPLES || !pts.every(isPoint)) return null;
    return { pointer: { page, x: x as number, y: y as number, laser: body.laser === true, down: body.down === true, pts } };
  }
  const { width, height, zoom, tab, seq } = body;
  if (![width, height, zoom].every((value) => Number.isFinite(value) && (value as number) > 0)) return null;
  const order = typeof tab === "string" && tab.length <= 16 && Number.isSafeInteger(seq) ? { tab, seq: seq as number } : {};
  const size = { width: width as number, height: height as number, zoom: zoom as number };
  return { view: { page, x: x as number, y: y as number, ...size, ...order } };
}

const tenth = (value: number) => Math.round(value * 10) / 10;

/**
 * Serialise a pointer with the points since the last frame, to a tenth of a
 * pixel: sixteen of them are a few hundred bytes, far inside one packet.
 */
export function pointerFrame(at: Omit<BoardPointer, "pts">, pts: readonly (readonly [number, number])[]): string {
  const points = pts.slice(-MAX_POINTER_SAMPLES).map(([px, py]) => [tenth(px), tenth(py)]);
  return JSON.stringify({ pointer: { ...at, x: tenth(at.x), y: tenth(at.y), pts: points } });
}

/** Never smaller than half the size the tutor sees it at: past that, handwriting on a phone is a smudge. */
const SMALLEST_FOLLOW = 0.5;

/**
 * Where a screen should sit to show what the tutor is showing.
 *
 * All of the tutor's view, centred, when it fits at a readable size. On a
 * phone it does not, so the screen stays inside the tutor's view and centres
 * on `focus` — the pointer, which is where the writing is.
 */
export function followView(
  view: TutorView,
  screen: { width: number; height: number },
  focus?: { x: number; y: number },
): { scrollX: number; scrollY: number; zoom: number } {
  const fit = Math.min(screen.width / view.width, screen.height / view.height);
  // Excalidraw's own limits on zoom are a tenth and thirty.
  const zoom = Math.min(30, Math.max(0.1, fit, view.zoom * SMALLEST_FOLLOW));
  const along = (start: number, size: number, shown: number, point = start) =>
    shown >= size ? start - (shown - size) / 2 : Math.min(start + size - shown, Math.max(start, point - shown / 2));
  return {
    scrollX: -along(view.x, view.width, screen.width / zoom, focus?.x),
    scrollY: -along(view.y, view.height, screen.height / zoom, focus?.y),
    zoom,
  };
}

/** Is this point off the screen, or close enough to its edge that the next word will be? */
export function nearEdge(point: { x: number; y: number }, view: BoardView): boolean {
  const zoom = view.zoom.value || 1;
  const across = ((point.x + view.scrollX) * zoom) / view.width;
  const down = ((point.y + view.scrollY) * zoom) / view.height;
  return across < 0.1 || across > 0.9 || down < 0.1 || down > 0.9;
}

/** How far everything drawn and not erased reaches along one axis; from Infinity to -Infinity when nothing is. */
export function extent(elements: readonly BoardElement[], axis: "x" | "y"): { from: number; to: number } {
  let from = Infinity;
  let to = -Infinity;
  for (const element of elements) {
    const begin = Number(element[axis]);
    if (element.isDeleted || !Number.isFinite(begin)) continue;
    from = Math.min(from, begin);
    to = Math.max(to, begin + (Number(element[axis === "x" ? "width" : "height"]) || 0));
  }
  return { from, to };
}

/** How far in from the edge of the screen a picture fitted to it starts, in pixels. */
const FIT_MARGIN = 16;

/** How far down the screen the last line of a page sits when the tutor makes space below it: the end of the question stays in sight. */
const BELOW_SHARE = 0.25;

/**
 * The camera that reads a picture across the whole screen: as wide as the
 * screen less a margin, its top at the top. Fitted whole, an imported page of
 * A4 was a postage stamp on a laptop and unreadable on a phone. Null for a
 * screen with no size (behind another tab) or a picture with none.
 */
export function fitWidth(
  picture: BoardElement,
  screen: { width: number },
): { scrollX: number; scrollY: number; zoom: { value: number } } | null {
  const x = Number(picture.x);
  const y = Number(picture.y);
  const across = Number(picture.width);
  if (!screen.width || !Number.isFinite(x) || !Number.isFinite(y) || !(across > 0)) return null;
  // Excalidraw's own limits on zoom are a tenth and thirty.
  const zoom = Math.min(30, Math.max(0.1, (screen.width - 2 * FIT_MARGIN) / across));
  return { scrollX: FIT_MARGIN / zoom - x, scrollY: FIT_MARGIN / zoom - y, zoom: { value: zoom } };
}

/**
 * Where to scroll to write under everything on the page: its last line a
 * quarter of the way down the screen, and clear board under it. A tutor
 * working under a question used to scroll a page's length by hand to find
 * room. The `scrollY` for that, or null for an empty page.
 */
export function spaceBelow(elements: readonly BoardElement[], view: BoardView): number | null {
  const { to } = extent(elements, "y");
  return Number.isFinite(to) ? (view.height * BELOW_SHARE) / (view.zoom.value || 1) - to : null;
}

/**
 * One scrollbar: how far along it the thumb sits, and how long it is, both as
 * a share of the track, with the stretch of board the track stands for.
 *
 * It covers the screenful a page opens at, everything drawn and everything on
 * screen, and then one more screenful, so the bar never says the page has run
 * out: there is always room to write further down. Without the first of those,
 * scrolling an empty page did not move the bar at all.
 *
 * `drawn` is the elements' `extent`, for a caller that kept it from before.
 */
export function scrollbar(
  elements: readonly BoardElement[],
  view: BoardView,
  axis: "x" | "y",
  drawn = extent(elements, axis),
): { at: number; size: number; span: number } {
  const zoom = view.zoom.value || 1;
  const shown = (axis === "x" ? view.width : view.height) / zoom;
  const start = -(axis === "x" ? view.scrollX : view.scrollY);
  const from = Math.min(0, start, drawn.from);
  const to = Math.max(Math.max(0, start) + shown, drawn.to);
  const span = to + shown - from;
  return { at: (start - from) / span, size: shown / span, span };
}
