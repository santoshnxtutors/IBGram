import { Component, type ReactElement, type ReactNode, memo } from "react";
import { act, render, within } from "@testing-library/react";
import { type Room, RoomEvent } from "livekit-client";
import { vi } from "vitest";

import type { BoardElement, BoardView } from "@/lib/studio/board";

import type { KeptPage } from "../save-board";

/**
 * A class with the pixels, the socket and the database taken out.
 *
 * Everything else is the real thing, one set of it per person: a test seats a
 * tutor and some students, lets one of them draw, and looks at what is on the
 * others' boards. What is faked keeps the behaviour the board leans on, each
 * read in the installed bundles because each is easy to assume backwards.
 */

/** Time passing, with everything it sets off landing before this returns. */
export const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/* -------------------------------------------------------------- the canvas */

type Cursor = { username?: string; button: string; pointer: { x: number; y: number; tool: string } };
type AppState = BoardView & { activeTool: { type: string }; collaborators: Map<string, Cursor> };
type Scene = {
  elements?: readonly BoardElement[];
  appState?: Partial<AppState>;
  collaborators?: Map<string, Cursor>;
};
type CanvasProps = {
  excalidrawAPI: (api: unknown) => void;
  onChange: (elements: readonly BoardElement[], state: AppState) => void;
  onPointerUpdate?: (update: { pointer: { x: number; y: number; tool: string }; button: string }) => void;
  viewModeEnabled?: boolean;
  gridModeEnabled?: boolean;
  children?: ReactNode;
};

/** Every canvas opened so far, in the order they opened. */
export const canvases: FakeCanvas[] = [];

/** The size the next canvas opens at. */
const screenSize = { width: 1000, height: 600 };

/**
 * Excalidraw, as far as the board can tell:
 *
 *   - `getSceneElements` leaves erased elements out, and `onChange` is handed
 *     them all;
 *   - `onChange` fires after EVERY update, a scroll or a selection included,
 *     with the render and not inside `updateScene`, so `getAppState()` straight
 *     after a move still answers with where it was;
 *   - it is memo'd, so it is painted again only when a prop changes.
 */
export class FakeCanvas extends Component<CanvasProps, AppState> {
  elements: readonly BoardElement[] = [];
  /** Paintings the board asked for by handing over a new prop. */
  repaints = 0;
  fit = vi.fn();
  clearHistory = vi.fn();
  state: AppState = {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    ...screenSize,
    activeTool: { type: "freedraw" },
    collaborators: new Map(),
  };

  api = {
    updateScene: ({ elements, appState, collaborators }: Scene) => {
      if (appState) this.setState(appState as AppState);
      if (elements) this.put(elements);
      if (collaborators) this.setState({ collaborators });
    },
    getSceneElements: () => this.elements.filter((element) => !element.isDeleted),
    getSceneElementsIncludingDeleted: () => this.elements,
    getAppState: () => this.state,
    scrollToContent: this.fit,
    setActiveTool: (activeTool: { type: string }) => this.setState({ activeTool }),
    history: { clear: this.clearHistory },
  };

  put(elements: readonly BoardElement[]) {
    this.elements = [...elements];
    this.setState({});
  }

  componentDidMount() {
    canvases.push(this);
    this.props.excalidrawAPI(this.api);
    this.props.onChange(this.elements, this.state);
  }

  componentDidUpdate(before: CanvasProps) {
    if (before !== this.props) this.repaints += 1;
    this.props.onChange(this.elements, this.state);
  }

  render() {
    return (
      <div className={`excalidraw ${this.props.viewModeEnabled ? "excalidraw--view-mode" : ""}`}>{this.props.children}</div>
    );
  }

  /* ------------------------------------------------ what a person does */

  /** Their own pen, or a drag: these elements, over whatever is there. */
  draw(...drawn: BoardElement[]) {
    const byId = new Map(this.elements.map((element) => [element.id, element]));
    for (const element of drawn) byId.set(element.id, element);
    return act(async () => this.put([...byId.values()]));
  }

  erase(id: string) {
    const element = this.elements.find((one) => one.id === id)!;
    return this.draw({ ...element, isDeleted: true, version: element.version + 1 });
  }

  /** The canvas moving under them, by wheel or by hand. */
  move(to: Partial<BoardView>) {
    return act(async () => this.setState(to as AppState));
  }

  point(x: number, y: number, { tool = "pointer", button = "up" } = {}) {
    return act(async () => this.props.onPointerUpdate?.({ pointer: { x, y, tool }, button }));
  }

  /** What is there to look at: the elements nobody has erased. */
  get shown() {
    return this.elements.filter((element) => !element.isDeleted).map((element) => element.id);
  }
}

const item = (name: string) =>
  function MenuItem() {
    return <span data-testid={`menu-${name}`} />;
  };

/** `vi.mock("@excalidraw/excalidraw", async () => (await import("./fake-class")).excalidraw)` */
export const excalidraw = {
  Excalidraw: memo(FakeCanvas),
  MainMenu: Object.assign(({ children }: { children: ReactNode }) => <nav>{children}</nav>, {
    Separator: () => <hr />,
    DefaultItems: Object.fromEntries(
      ["SaveAsImage", "Export", "SearchMenu", "ChangeCanvasBackground", "ClearCanvas", "Help", "Socials", "ToggleTheme"].map(
        (name) => [name, item(name)],
      ),
    ),
  }),
};

export function stroke(id: string, version = 1, rest: Partial<BoardElement> = {}): BoardElement {
  return { id, version, versionNonce: version, type: "freedraw", x: 0, y: 0, width: 10, height: 10, ...rest };
}

/* ---------------------------------------------------------------- the wire */

export type Person = { identity: string; name: string; attributes: Readonly<Record<string, string>> };
type Options = { topic?: string; reliable?: boolean; destinationIdentities?: string[] };
type Handler = (...args: never[]) => void;
type StreamHandler = (reader: AsyncIterable<string>, from: { identity: string }) => void;

export const person = (role: string, identity = `${role}-1`): Person => ({ identity, name: identity, attributes: { role } });

export class FakeRoom {
  state = "connected";
  remoteParticipants = new Map<string, Person>();
  localParticipant: Person & {
    publishData: (payload: Uint8Array, options?: Options) => Promise<void>;
    sendText: (text: string, options?: Options) => Promise<void>;
  };
  private listeners = new Map<string, Set<Handler>>();
  streams = new Map<string, StreamHandler>();

  constructor(wire: Wire, me: Person) {
    this.localParticipant = {
      ...me,
      publishData: (payload, options = {}) => wire.post(this, payload, options),
      sendText: (text, options = {}) => wire.post(this, text, options),
    };
  }

  on(event: string, handler: Handler) {
    this.listeners.set(event, (this.listeners.get(event) ?? new Set()).add(handler));
    return this;
  }

  off(event: string, handler: Handler) {
    this.listeners.get(event)?.delete(handler);
    return this;
  }

  /** LiveKit's own throws too: a handler left behind by the last render breaks the next. */
  registerTextStreamHandler(topic: string, handler: StreamHandler) {
    if (this.streams.has(topic)) throw new Error(`A text stream handler for topic "${topic}" has already been set.`);
    this.streams.set(topic, handler);
  }

  unregisterTextStreamHandler(topic: string) {
    this.streams.delete(topic);
  }

  emit(event: string, ...args: unknown[]) {
    for (const handler of [...(this.listeners.get(event) ?? [])]) (handler as (...all: unknown[]) => void)(...args);
  }
}

type Sent = {
  from: string;
  topic?: string;
  to?: string[];
  stream: boolean;
  reliable?: boolean;
  bytes: number;
  // Whatever a test looks for in it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

/**
 * LiveKit between them: a packet reaches everybody else, or the people it
 * names, with the SFU's own record of who sent it. Somebody whose connection is
 * down gets nothing and is refused, which LiveKit writes to the console.
 */
export class Wire {
  rooms = new Map<string, FakeRoom>();
  sent: Sent[] = [];
  refused = 0;

  join(who: Person, { hidden = false, state = "connected" } = {}): FakeRoom {
    const room = new FakeRoom(this, who);
    room.state = state;
    const others = [...this.rooms.values()];
    for (const other of others) {
      if (this.visible.has(other.localParticipant.identity)) {
        room.remoteParticipants.set(other.localParticipant.identity, this.people.get(other.localParticipant.identity)!);
      }
      if (!hidden) other.remoteParticipants.set(who.identity, who);
    }
    this.people.set(who.identity, who);
    if (!hidden) this.visible.add(who.identity);
    this.rooms.set(who.identity, room);
    if (!hidden) for (const other of others) other.emit(RoomEvent.ParticipantActive, who);
    return room;
  }

  private people = new Map<string, Person>();
  private visible = new Set<string>();

  /** They have gone: closed the tab, or the line went for good. */
  leave(identity: string) {
    const who = this.people.get(identity)!;
    this.rooms.get(identity)!.state = "disconnected";
    this.rooms.delete(identity);
    return act(async () => {
      for (const other of this.rooms.values()) {
        if (other.remoteParticipants.delete(identity)) other.emit(RoomEvent.ParticipantDisconnected, who);
      }
    });
  }

  /** The line goes, with the room still on their screen. */
  drop(identity: string) {
    this.rooms.get(identity)!.state = "reconnecting";
  }

  /** It is back: mended by LiveKit itself, or on a connection of its own. */
  back(identity: string, event: RoomEvent.Reconnected | RoomEvent.Connected) {
    const room = this.rooms.get(identity)!;
    room.state = "connected";
    return act(async () => room.emit(event));
  }

  post(from: FakeRoom, body: Uint8Array | string, options: Options): Promise<void> {
    if (from.state !== "connected") {
      this.refused += 1;
      return Promise.reject(new Error("cannot send before the room is connected"));
    }
    const stream = typeof body === "string";
    const text = stream ? body : new TextDecoder().decode(body);
    const { identity } = from.localParticipant;
    const { topic, reliable, destinationIdentities: to } = options;
    this.sent.push({ from: identity, topic, to, stream, reliable, bytes: text.length, body: JSON.parse(text) });
    for (const [whose, room] of this.rooms) {
      if (room === from || (to && !to.includes(whose))) continue;
      queueMicrotask(() => {
        if (room.state !== "connected") return;
        if (stream) room.streams.get(topic!)?.(inPieces(text), { identity });
        else this.hand(room, text, topic, identity);
      });
    }
    return Promise.resolve();
  }

  private hand(room: FakeRoom, text: string, topic?: string, identity?: string) {
    const sender = identity ? room.remoteParticipants.get(identity) : undefined;
    room.emit(RoomEvent.DataReceived, new TextEncoder().encode(text), sender, undefined, topic, undefined, identity);
  }

  /** A frame nobody's board sent: from our server when `identity` is left out, or crafted by somebody in the room. */
  deliver(to: string, topic: string, frame: unknown, identity?: string) {
    const text = typeof frame === "string" ? frame : JSON.stringify(frame);
    return act(async () => this.hand(this.rooms.get(to)!, text, topic, identity));
  }

  /** What one person sent on a topic, oldest first. */
  from(identity: string, topic: string) {
    return this.sent.filter((frame) => frame.from === identity && frame.topic === topic);
  }
}

async function* inPieces(text: string) {
  for (let at = 0; at < text.length; at += 15_000) yield text.slice(at, at + 15_000);
}

/* --------------------------------------------------------------- the seats */

/** Put somebody in front of a screen, and wait for the board on it to open. */
export async function sit(
  wire: Wire,
  who: Person,
  ui: (room: Room) => ReactElement,
  { width = 1000, height = 600, hidden = false, state = "connected" } = {},
) {
  Object.assign(screenSize, { width, height });
  const room = wire.join(who, { hidden, state });
  const opened = canvases.length;
  const view = render(ui(room as unknown as Room));
  for (let tries = 0; canvases.length === opened && tries < 100; tries += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  const canvas = canvases[opened];
  if (!canvas) throw new Error("The board did not open.");
  // What opening it sent, and what that brought back.
  await advance(0);
  return { ...within(view.container), container: view.container, unmount: view.unmount, rerender: view.rerender, room, canvas };
}

/* -------------------------------------------------------------- the record */

/** `board/route.ts`, with a row per page named back to the browser. Its own rules have their own tests. */
export class FakeRecord {
  rows = new Map<string, BoardElement[]>();
  pages: KeptPage[] = [];
  saves: { page: string; still: string | null; final: boolean; elements: BoardElement[]; keepalive: boolean }[] = [];
  reads: string[] = [];
  /** What the next saves are refused with, in order. */
  refuse: number[] = [];

  constructor() {
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => this.answer(url, init));
  }

  private async answer(url: string, init?: RequestInit) {
    const ok = (body: object) => ({ ok: true, status: 200, json: async () => body });
    const no = (status: number) => ({ ok: false, status, json: async () => null });
    const query = new URL(url, "http://localhost").searchParams;
    if (init?.method !== "POST") {
      this.reads.push(url);
      const still = query.get("still");
      if (!still) return ok({ pages: this.pages });
      const elements = this.rows.get(still);
      return elements ? ok({ elements }) : no(404);
    }
    const status = this.refuse.shift();
    if (status) return no(status);
    const page = query.get("page")!;
    const named = query.get("still");
    const elements = JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as BoardElement[];
    this.saves.push({ page, still: named, final: query.get("final") === "1", elements, keepalive: init.keepalive === true });
    const still = named ?? `still-${this.rows.size + 1}`;
    this.rows.set(still, elements);
    return ok({ still });
  }

  /** The last save of a page, as the ids on it. */
  saved(page: string) {
    return this.saves.filter((save) => save.page === page).at(-1)?.elements.map((element) => element.id);
  }
}
