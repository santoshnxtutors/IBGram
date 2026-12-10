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
 * Returns a new array; never mutates either input. Order follows the local
 * scene, with genuinely new elements appended — Excalidraw's array order is
 * z-order, so reordering on every merge would make remote strokes jump in
 * front of local ones mid-lesson.
 */
export function reconcile(
  local: readonly BoardElement[],
  incoming: readonly BoardElement[],
): BoardElement[] {
  const byId = new Map<string, BoardElement>();
  for (const element of local) byId.set(element.id, element);

  const appended: BoardElement[] = [];
  for (const element of incoming) {
    const mine = byId.get(element.id);
    if (!mine) {
      byId.set(element.id, element);
      appended.push(element);
      continue;
    }
    byId.set(element.id, winner(mine, element));
  }

  return [...local.map((element) => byId.get(element.id) ?? element), ...appended];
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

/** The version map to remember after a broadcast. */
export function versionsOf(elements: readonly BoardElement[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const element of elements) map.set(element.id, element.version);
  return map;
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

/**
 * Pack elements into frames of at most `maxBytes` each.
 *
 * A diff too big for one frame used to be dropped whole, and because the
 * sender then never advanced past it, every later diff carried it too and was
 * dropped as well: one long stroke stopped the board for the rest of the
 * lesson. Now a big diff is split across frames — `reconcile` merges per
 * element and in any order — and only an element too big for a frame on its
 * own is left out, in `oversized`, for the caller to say so.
 */
export function packFrames(
  elements: readonly BoardElement[],
  maxBytes: number,
  /**
   * The page these strokes belong to. Given, every frame is
   * `{"page":…,"elements":[…]}`, so a receiver files them under that page
   * instead of whichever one it happens to have open.
   */
  page?: string,
): { frames: string[]; oversized: BoardElement[] } {
  const encoder = new TextEncoder();
  const head = page === undefined ? "[" : `{"page":${JSON.stringify(page)},"elements":[`;
  const tail = page === undefined ? "]" : "]}";
  const overhead = encoder.encode(head + tail).byteLength;
  const frames: string[] = [];
  const oversized: BoardElement[] = [];
  let parts: string[] = [];
  // The wrapper, plus one comma per element after the first.
  let bytes = overhead;

  for (const element of elements) {
    const part = JSON.stringify(element);
    const size = encoder.encode(part).byteLength;
    if (size + overhead > maxBytes) {
      oversized.push(element);
      continue;
    }
    const added = size + (parts.length > 0 ? 1 : 0);
    if (bytes + added > maxBytes) {
      frames.push(`${head}${parts.join(",")}${tail}`);
      parts = [];
      bytes = overhead;
    }
    bytes += size + (parts.length > 0 ? 1 : 0);
    parts.push(part);
  }
  if (parts.length > 0) frames.push(`${head}${parts.join(",")}${tail}`);
  return { frames, oversized };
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
 * LiveKit's reliable data channel fragments above roughly this, and a board
 * paste of a large image would otherwise stall the channel that the lesson's
 * own signalling shares. A bigger diff is split across frames (`packFrames`).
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
   * the shape before the board had pages: the receiver's open page.
   */
  | { kind: "elements"; elements: BoardElement[]; page?: string }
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
    const elements = raw.filter(isElement);
    return elements.length > 0 ? { kind: "elements", elements } : null;
  }

  if (!raw || typeof raw !== "object") return null;
  const frame = raw as Record<string, unknown>;

  // A page's strokes. A frame naming no usable page is dropped rather than
  // guessed: filed under the open page, it is the page-2-on-page-1 bug.
  if (Array.isArray(frame.elements)) {
    const page = frame.page;
    if (typeof page !== "string" || page.length === 0 || page.length > 64) return null;
    const elements = frame.elements.filter(isElement);
    return elements.length > 0 ? { kind: "elements", elements, page } : null;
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
 */
export function mayModerate(sender: { identity?: string } | null | undefined): boolean {
  return !sender;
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
