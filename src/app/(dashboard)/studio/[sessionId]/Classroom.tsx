"use client";

import {
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Hand,
  Keyboard,
  LogOut,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Sun,
  Video,
  VideoOff,
  Volume2,
  Wifi,
  WifiLow,
  WifiOff,
  X,
} from "lucide-react";
import {
  ConnectionQuality,
  ConnectionState,
  DisconnectReason,
  type LocalTrackPublication,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  type TrackPublication,
  VideoQuality,
} from "livekit-client";

import { reconnectPlan } from "@/lib/student/preflight";
import { degradeLevel, stepFor, type Layer, type LineGrade } from "@/lib/studio/degradation";
import { forgetEntry, hasEntry, keepEntry, keptEntry } from "@/lib/studio/entry";
import { isField, roomKey } from "@/lib/studio/keys";
import { type StageView, fromTutor, isStageView, spotlightStage } from "@/lib/studio/moderation";
import { sampleNetwork } from "@/lib/studio/network-stats";
import { reloadIfDeployed, useReloadOnDeploy } from "@/lib/studio/poll";
import { recall, remember } from "@/lib/studio/remember";
import { TOKEN_TTL_SECONDS } from "@/lib/studio/tokens";

import { leaveStudioAction, endStudioAction, reportGradeAction } from "./actions";
import { Annotate } from "./Annotate";
import { AttendanceConfirm } from "./AttendanceConfirm";
import { Board, type BoardPictures, preloadBoard } from "./Board";
import { Breakout } from "./Breakout";
import { Controls } from "./Controls";
import { HandQueue, useSpotlight } from "./HandQueue";
import { IaEeDocument } from "./IaEeDocument";
import { InRoomNote } from "./InRoomNote";
import { LessonClock } from "./LessonClock";
import { Lobby } from "./Lobby";
import { MathsBoard } from "./MathsBoard";
import { PanelBoundary } from "./PanelBoundary";
import { PastPaper } from "./PastPaper";
import { Polls } from "./Polls";
import { Preflight, type PreflightDevices } from "./Preflight";
import { Recap } from "./Recap";
import { Refused } from "./Refused";
import { rejoinStudioAction } from "./rejoin-actions";
import { savePreflightAction } from "./preflight-actions";
import { type PanelState, SidePanel } from "./SidePanel";
import { VideoDock } from "./VideoDock";
import { VideoTile } from "./VideoTile";
import { useStage } from "./useStage";
import { WaitingRoom } from "./WaitingRoom";
import { Whisper } from "./Whisper";

/**
 * The live classroom.
 *
 * ## Why `livekit-client` directly rather than `@livekit/components-react`
 *
 * The components package would be fewer lines, and it ships its own DOM and
 * its own stylesheet. This classroom has to look like IB Gram and behave like
 * a lesson — a tutor-first layout, a student who cannot mute their tutor, a
 * leave button that writes attendance — and reskinning somebody else's
 * component tree to get there is more work than rendering tracks ourselves,
 * not less. `Room` already does the genuinely hard parts: subscription,
 * simulcast layer selection, ICE restarts and reconnection.
 *
 * ## The rule this file exists to enforce
 *
 * **Nothing here grants a permission.** `canPublish` and `canModerate` arrive
 * as props, they came from signed token claims, and the SFU enforces them
 * regardless of what this component renders. Hiding the microphone button for
 * an observer is a courtesy so the UI does not lie; the ban itself is in the
 * token. If this file disagreed with the token, the token would win — which is
 * the correct way round and why the buttons are rendered from the same props
 * the token was minted from.
 *
 * ## Why this file is a composition and almost nothing else
 *
 * Every panel below owns its own data-channel topic, its own server action and
 * its own refusals — the board, the graph, past papers, polls, hands, the
 * lobby, whispers, breakouts, the note, attendance and the recap. This file
 * decides only *what is on screen* and *who may see the control*. That split
 * is deliberate: a classroom that reached into each panel to decide what it
 * may do would be the one place every permission bug ends up.
 */

type Props = {
  token: string;
  url: string;
  /** Seconds `token` lives from when the page minted it — `joinStudio`'s `expiresIn`. */
  expiresIn?: number;
  roomId: string;
  /** The `TeachingSession` this room is for — the note, attendance and the recap all need it. */
  sessionId: string;
  role: string;
  canPublish: boolean;
  canModerate: boolean;
  displayName: string;
  /** The class's times, epoch ms, for the lesson clock. */
  startsAt?: number;
  endsAt?: number;
};

type Peer = {
  identity: string;
  name: string;
  isLocal: boolean;
  videoTrack: Track | null;
  audioTrack: Track | null;
  speaking: boolean;
  muted: boolean;
  quality: ConnectionQuality;
  /** The tutor's seat, by the role signed into their token. */
  tutor: boolean;
};

/** The ladder's layers and LiveKit's simulcast qualities, both ways (`degradation.ts`). */
const QUALITY_OF: Record<Layer, VideoQuality> = {
  high: VideoQuality.HIGH,
  medium: VideoQuality.MEDIUM,
  low: VideoQuality.LOW,
};
const LAYER_OF: Partial<Record<VideoQuality, Layer>> = {
  [VideoQuality.HIGH]: "high",
  [VideoQuality.MEDIUM]: "medium",
  [VideoQuality.LOW]: "low",
};

/** The main area. The board and the graph stay mounted once opened — see `opened`. */
type View = StageView;

/** Where the tutor is, as the end of "Your tutor is…". */
const TUTOR_IS: Record<View, string> = {
  people: "back on People",
  board: "on the board",
  maths: "on the graph",
  paper: "on the past paper",
  iaee: "on the IA / EE",
};

/**
 * The side rail. `teach` and `ops` are tutor-side only.
 *
 * `doubts` is a rail of its own, not a second tab row inside the chat: two rows
 * read "Chat" above "Chat | Doubts", and the panel under them sat 64px short of
 * the rail's edge.
 */
type Rail = "chat" | "doubts" | "hands" | "polls" | "teach" | "ops";

/**
 * Where the rejoin ladder has got to.
 *
 * `retrying` and `stopped` keep the room on screen, because `reconnectPlan`'s
 * copy promises the board and the chat are still there — and they are, still
 * mounted behind the banner. `waiting` and `refused` replace the room with
 * the screen `page.tsx` renders for the same answer from `joinStudio`.
 */
type Rejoin =
  | { kind: "retrying"; message: string }
  | { kind: "stopped"; message: string }
  | { kind: "waiting"; message: string }
  | { kind: "refused"; reason: string; message: string };

/**
 * How close to its expiry a token is no longer worth presenting.
 *
 * The SFU checks it at the handshake, which can take seconds on a phone, and
 * its age here is counted from when it reached the browser rather than from
 * when the server signed it.
 */
const TOKEN_MARGIN_MS = 30_000;

/** How long a POOR grade has to last before low-bandwidth mode switches itself on. */
const POOR_LINE_MS = 15_000;

/** The connection's grade is written at most once in this long — see `onQuality`. */
const GRADE_REPORT_MS = 60_000;

/** Best to worst, so a minute is reported by the worst grade it saw. */
const GRADES: readonly LineGrade[] = ["good", "fair", "poor"];

/** The board is fetched ahead this long after somebody connects, once the room itself has loaded. */
const PRELOAD_BOARD_MS = 3_000;

/** How long a passing line such as "Microphone back on" stays before it goes by itself. */
const NOTICE_MS = 6_000;

/** How long a picture on its way to the board waits for the board to open. */
const BOARD_OPENS_MS = 5_000;

/**
 * The board's way in for a picture. It is there a render after the board is
 * first opened, and a picture is what opened it, so the picture waits for it.
 */
async function boardOpens(pictures: RefObject<BoardPictures | null>): Promise<BoardPictures> {
  for (let waited = 0; !pictures.current && waited < BOARD_OPENS_MS; waited += 100) {
    await new Promise((go) => setTimeout(go, 100));
  }
  if (!pictures.current) throw new Error("The board did not open, so nothing was added. Open the board, then try again.");
  return pictures.current;
}

/** What the room opens with when the pre-flight handed nothing over: nothing switched on. */
const NOTHING_ON: PreflightDevices = { cameraId: null, microphoneId: null, video: true, micOn: false, camOn: false };

/** What this person has switched on, as a rejoin or a breakout puts it back. */
type Held = { mic: boolean; cam: boolean; share: boolean };

/** `sessionStorage` raises no event in the tab that wrote it, so there is nothing to subscribe to. */
const noChanges = () => () => {};

/**
 * Tailwind's `lg`, where the side rail fits beside the stage. Below it the rail
 * is a sheet over the board, and the room has to know which, because only a
 * sheet somebody opened is a chat they have read. No `matchMedia` (a test
 * page) reads as wide, the layout the room had before.
 */
const WIDE = "(min-width: 64rem)";
const onWidth = (change: () => void) => {
  const query = window.matchMedia?.(WIDE);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
};
const isWide = () => window.matchMedia?.(WIDE).matches ?? true;
const wideOnServer = () => true;

/**
 * The share picker, asked for a window rather than the desktop — see
 * `toggleShare`, which says why each of these is set.
 */
const SHARE_PICKER = {
  audio: false,
  // Text, not video: tells the encoder to favour sharpness over frame
  // rate, which is what a worked solution on a page needs.
  contentHint: "detail",
  selfBrowserSurface: "exclude",
  surfaceSwitching: "include",
} as const;

/**
 * What a refused device actually means, in the tutor's words.
 *
 * Matched on the DOMException `name`, not on message text. `getUserMedia`
 * rejects with a small set of standard names and the messages differ by
 * browser and by locale — a substring match on them is a guess that reads
 * like a diagnosis.
 */
function deviceRefusal(err: unknown, what: "microphone" | "camera"): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") {
    return `Your browser blocked the ${what}. Click the padlock in the address bar, allow it for this site, then press the button again — you do not need to rejoin.`;
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return `No ${what} was found. Plug one in, or carry on without it — the class works either way.`;
  }
  if (name === "NotReadableError") {
    return `Another app is using your ${what}. Close it and press the button again.`;
  }
  return `Could not turn the ${what} on. Press the button again, or carry on without it.`;
}

/** LiveKit's own grade, mapped to the three words the database stores. */
function gradeOf(quality: ConnectionQuality): "good" | "fair" | "poor" {
  if (quality === ConnectionQuality.Excellent || quality === ConnectionQuality.Good) return "good";
  if (quality === ConnectionQuality.Poor) return "poor";
  return "fair";
}

/** This person's own line, as the chip in the top bar says it, and what that means for the lesson. */
const LINE: Record<LineGrade, { word: string; Icon: typeof Wifi; tone: string; why: string }> = {
  good: {
    word: "Good",
    Icon: Wifi,
    tone: "var(--ac-ok)",
    why: "Your connection is good. Sound, video and the board should all be smooth.",
  },
  fair: {
    word: "Fair",
    Icon: WifiLow,
    tone: "var(--ac-warn)",
    why: "Your connection is fair. Video may look softer for a while so the sound stays clear.",
  },
  poor: {
    word: "Weak",
    Icon: WifiOff,
    tone: "var(--ac-danger)",
    why: "Your connection is weak. Video is cut back first, so you can still hear the class and follow the board.",
  },
};

/**
 * One `Room`, configured once.
 *
 * Hoisted out of the component because a breakout needs a second one, and a
 * breakout whose simulcast or reconnect policy differed from the class it is
 * part of would behave differently for no reason anybody could see.
 */
function newRoom(): Room {
  return new Room({
    /**
     * Simulcast on, and the capture resolution capped at 720p.
     *
     * §5.7.1's arithmetic is the reason: the constraint is bandwidth, not
     * CPU, and 1080p roughly doubles the egress per publisher for a gain
     * nobody can see in a 1-to-1 tuition window. Simulcast is what lets
     * the SFU drop a struggling student to a lower layer instead of
     * freezing them.
     */
    videoCaptureDefaults: { resolution: { width: 1280, height: 720 } },
    publishDefaults: { simulcast: true, videoCodec: "vp8" },
    /**
     * LiveKit's own retries run on `reconnectPlan`, the same ladder the
     * classroom's rejoin runs on, so the two cannot disagree about the
     * delays or about when two minutes are up. Returning null is what makes
     * LiveKit stop and hand the drop to the rejoin below.
     */
    reconnectPolicy: {
      nextRetryDelayInMs: ({ elapsedMs, retryCount }) => {
        const plan = reconnectPlan({ droppedAt: 0, now: elapsedMs, attempts: retryCount });
        return plan.action === "retry" ? plan.delayMs : null;
      },
    },
    adaptiveStream: true,
    dynacast: true,
  });
}

/**
 * The heavy panels, drawn again only when what they are handed changes.
 *
 * The room re-renders whenever a speaking ring lights or goes out, and every
 * one of these used to re-render with it — the board, the graph, the paper,
 * the whole chat transcript — over and over while two people talked. What
 * they are handed is a primitive, a ref or a stable callback, so the memo
 * holds; a new inline function passed to one of them would quietly undo it.
 */
const MemoBoard = memo(Board);
const MemoMathsBoard = memo(MathsBoard);
const MemoPastPaper = memo(PastPaper);
const MemoIaEeDocument = memo(IaEeDocument);
const MemoSidePanel = memo(SidePanel);
const MemoPolls = memo(Polls);
const MemoControls = memo(Controls);
/** A tile is drawn again when its own person changes, not when somebody else does (`snapshot` keeps the rest). */
const MemoVideoTile = memo(VideoTile);

export function Classroom({
  token,
  url,
  expiresIn = TOKEN_TTL_SECONDS,
  roomId,
  sessionId,
  role,
  canPublish,
  canModerate,
  displayName,
  startsAt,
  endsAt,
}: Props) {
  /**
   * The breakout this person has been moved into, or null for the class.
   *
   * Held in STATE, never in the URL. The token is minted per person per room
   * — `page.tsx` says it is "never embedded in a shareable link" — and a query
   * string is shared, logged by every proxy and kept in history, while a hash
   * never reaches a server component at all. So entering a breakout is a
   * second connection from this same mounted page, not a navigation.
   */
  const [breakout, setBreakout] = useState<{ token: string; url: string } | null>(null);

  const classRoom = useMemo(() => newRoom(), []);
  /**
   * A breakout is a different provider room, so it gets its own `Room`.
   *
   * Connecting the class `Room` a second time would tear down every listener
   * below and leave nothing to come back to — and both rooms are live objects
   * with their own sockets, which is exactly why this is two of them.
   */
  const breakoutRoom = useMemo(() => (breakout ? newRoom() : null), [breakout]);

  /** Whichever room this person is actually in. Every panel below binds to it. */
  const room = breakoutRoom ?? classRoom;
  const live = breakout ?? { token, url };

  /**
   * Nothing connects until the pre-flight check has been passed through.
   *
   * §T6: *"Pre-flight device and bandwidth check first, every time."* Gating
   * the connection rather than showing the check beside it is the difference
   * between a check and a decoration — a tutor who is already in the room will
   * not read it.
   */
  const [entered, setEntered] = useState(false);
  const devices = useRef<PreflightDevices | null>(null);

  /**
   * Whether an earlier page of this tab went into this class (`hasEntry`),
   * read through React so the server and the first client render agree: the
   * server cannot see a tab's storage, so `undefined` there renders a neutral
   * line and the browser decides. A first visit reads false and gets the
   * check at once.
   */
  const returning = useSyncExternalStore(noChanges, () => hasEntry(sessionId), () => undefined);
  /** What it kept was too old to trust, so the check runs after all. */
  const [keptStale, setKeptStale] = useState(false);
  const checking = !entered && (returning === false || keptStale);

  const [state, setState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const [rejoin, setRejoin] = useState<Rejoin | null>(null);
  /** A passing line in the room: "Microphone back on", "Your tutor turned your microphone off". */
  const [notice, setNotice] = useState<string | null>(null);
  /** The browser would not play the class's sound until somebody taps. */
  const [audioBlocked, setAudioBlocked] = useState(false);

  /**
   * The buttons as last drawn — what "on at the moment of the drop" means —
   * and what the next connection should put back. `restore` is null when there
   * is nothing to put back, and the pre-flight's choice applies instead.
   */
  const held = useRef<Held>({ mic: false, cam: false, share: false });
  const restore = useRef<Held | null>(null);
  useEffect(() => {
    held.current = { mic: micOn, cam: camOn, share: sharing };
  }, [micOn, camOn, sharing]);
  /** Set while this person's own mute is in flight, so it is not reported as the tutor's. */
  const ownMute = useRef(false);

  /**
   * Low-bandwidth mode: no camera video, in either direction.
   *
   * It starts where the pre-flight left it — `recommendedMode` turns it on for
   * a line that cannot carry a video layer — and that screen tells the student
   * to switch it off from the bar whenever they like, so it is a switch, not a
   * verdict. Remote cameras are unsubscribed rather than hidden: a tile
   * that is merely hidden is still being downloaded.
   */
  const [lowBandwidth, setLowBandwidth] = useState(false);
  /** Set when the room switched it on for a sustained poor line, so the bar can say why. */
  const [autoLowBandwidth, setAutoLowBandwidth] = useState(false);
  /** This person's own line, as LiveKit grades it: a weak one lowers received video layers first. */
  const [lineGrade, setLineGrade] = useState<LineGrade>("good");

  const isTutor = role === "tutor";
  const [view, setView] = useState<View>("people");

  /**
   * Light or dark, for this room only.
   *
   * §4.1 took dark mode out of scope for the dashboard, and that holds — one
   * palette, verified once. The classroom is the exception: a tutor is in here
   * twenty-plus hours a week, much of it after dark, looking at a large bright
   * rectangle.
   *
   * Read in an effect rather than a lazy `useState` initialiser, because this
   * component server-renders: reading `localStorage` during the first render
   * produces different HTML on the server and the client, which is a hydration
   * mismatch. Wrapped in try/catch because storage throws in a private window.
   */
  const [theme, setTheme] = useState<"light" | "dark">("light");

  /**
   * Read on the way in — the "Go in" press, or a reload going straight back —
   * not in an effect of its own.
   *
   * Three things fall out of that. It lands in the same batch as `entered`,
   * so there is no `setState` in an effect to cascade a render. It runs before
   * the classroom first paints, because the pre-flight gate gates it — so the
   * room never flashes light and then goes dark. And it cannot be a hydration
   * mismatch, because the server never rendered the room at all.
   *
   * Wrapped because storage throws in a private window and returns null with
   * site data cleared; neither may stop a lesson starting.
   */
  const applyStoredTheme = useCallback(() => {
    try {
      const kept = localStorage.getItem("ibgram.studio.theme");
      if (kept === "dark" || kept === "light") setTheme(kept);
    } catch {
      /* no storage, no preference — light stands */
    }
  }, []);

  const flipTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("ibgram.studio.theme", next);
      } catch {
        /* the choice still applies for this lesson, it just will not persist */
      }
      return next;
    });
  }, []);
  /**
   * Which heavy views have ever been opened.
   *
   * Excalidraw and JSXGraph are ~1MB each; both are loaded when first
   * opened and hidden thereafter rather than unmounted, because remounting
   * would drop the scene — a tutor flicking back to the faces for ten seconds
   * would erase the working. A lesson that never opens the board never loads it
   * at all.
   */
  const [opened, setOpened] = useState<Partial<Record<View, boolean>>>({ people: true });
  const [rail, setRail] = useState<Rail>("chat");
  /**
   * The side panel can be put away.
   *
   * On the board, width is the lesson: a 384px rail is a third of a laptop
   * screen that could be working space. Hidden rather than removed, so the
   * chat stays MOUNTED behind it — unmounting would drop the transcript, which
   * is the evidence §5.7.8 puts in place of a recording.
   *
   * Below `lg` it is a sheet over the board instead, shut until somebody opens
   * it. Under the stage it sat out of sight with its badges off, counted as
   * open and so as read, on a phone that had never scrolled down to it.
   */
  const [railOn, setRailOn] = useState({ room: true, full: false, sheet: false });

  /** What the side panel has that nobody has looked at yet, and this person's hand. */
  const [panel, setPanel] = useState<PanelState>({ unread: 0, doubts: 0, hands: 0, handUp: false });
  const handRef = useRef<(() => void) | null>(null);
  const toggleHand = useCallback(() => handRef.current?.(), []);
  /** A student's "I'm lost", pinned as their doubt by `SidePanel`. */
  const lostRef = useRef<(() => void) | null>(null);
  const sayLost = useCallback(() => lostRef.current?.(), []);

  /** The main area: the faces, the board and the rest of the tabs. */
  const stageRef = useRef<HTMLDivElement | null>(null);
  /**
   * The whole room goes full-screen, with everything but the stage put away.
   * It used to be the stage on its own, and then a student at the door, a
   * dropped connection and the microphone were all behind it: the board filled
   * the screen and nothing else could be seen or heard about.
   *
   * The page is what goes full-screen, with the room laid over it: the board's
   * dialogs (Help, the shape library) open on the page body, and were left
   * outside a full-screen room where nobody could see them.
   */
  const [realFullscreen, setRealFullscreen] = useState(false);
  /**
   * Safari on iPhone has no element full-screen at all (`requestFullscreen`
   * is undefined, and calling it threw). There the room is pinned over the
   * whole window instead, which is the same thing to the person holding it.
   */
  const [pinned, setPinned] = useState(false);
  const isFullscreen = realFullscreen || pinned;

  const wide = useSyncExternalStore(onWidth, isWide, wideOnServer);
  const railMode = !wide ? "sheet" : isFullscreen ? "full" : "room";
  const railOpen = railOn[railMode];
  const setRailOpen = useCallback((on: boolean) => setRailOn((was) => ({ ...was, [railMode]: on })), [railMode]);
  /** Show one of the side panels, bringing the rail back if it was put away. */
  const openRail = useCallback(
    (next: Rail) => {
      setRail(next);
      setRailOpen(true);
    },
    [setRailOpen],
  );

  const sheetOpen = !wide && railOpen;
  const sheetRef = useRef<HTMLElement | null>(null);
  const chatButton = useRef<HTMLButtonElement | null>(null);
  /** Where the cursor was when somebody opened the sheet themselves. A poll opening it moves nobody's cursor. */
  const sheetFrom = useRef<HTMLElement | null>(null);
  /** A panel opened by this person's own press or key: on a phone the cursor goes into the sheet, and back after. */
  const reach = useCallback(
    (next: Rail, from: Element | null = document.activeElement) => {
      if (!wide) sheetFrom.current = from instanceof HTMLElement ? from : null;
      openRail(next);
    },
    [wide, openRail],
  );
  const closeSheet = useCallback(() => {
    const back = sheetFrom.current?.isConnected ? sheetFrom.current : chatButton.current;
    setRailOpen(false);
    back?.focus();
  }, [setRailOpen]);
  useEffect(() => {
    if (!sheetOpen) return;
    if (sheetFrom.current) sheetRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeSheet();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      sheetFrom.current = null;
    };
  }, [sheetOpen, closeSheet]);

  /**
   * The tutor has asked the class something. Not while this person is
   * mid-sentence in the chat: the badge says so instead. On a phone the panel
   * is a sheet over the board, so it comes up by itself only for a student,
   * who can answer.
   */
  const [asked, setAsked] = useState(false);
  const onAsked = useCallback(() => {
    setAsked(true);
    if (!isField(document.activeElement) && (wide || role === "student")) openRail("polls");
  }, [openRail, wide, role]);
  if (asked && railOpen && rail === "polls") setAsked(false);

  useEffect(() => {
    const onChange = () => setRealFullscreen(Boolean(document.fullscreenElement));
    const onKey = (event: KeyboardEvent) => {
      // Not an Escape something on the board already answered, such as a student's laser going down.
      if (event.key === "Escape" && !event.defaultPrevented) setPinned(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    // Never throws at the caller: a browser that refuses full-screen (an
    // iframe without the permission) must not take the lesson down over a
    // view preference — it falls back to pinning the room.
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (pinned) {
      setPinned(false);
      return;
    }
    const whole = document.documentElement;
    if (typeof whole.requestFullscreen === "function") {
      void whole.requestFullscreen().catch(() => setPinned(true));
    } else {
      setPinned(true);
    }
  }, [pinned]);

  /** The board's "save now", for End class. */
  const boardFlush = useRef<(() => Promise<void>) | null>(null);
  /** The lesson note's unsent typing, sent before the class ends or the tutor leaves. Never rejects. */
  const noteFlush = useRef<(() => Promise<void>) | null>(null);

  /** Handed to the board so its own row has a full-board button. */
  const fullscreenControl = useMemo(
    () => ({ on: isFullscreen, toggle: toggleFullscreen }),
    [isFullscreen, toggleFullscreen],
  );

  /**
   * After a deploy every server action this page holds is gone from the
   * server, so the room keeps its video and loses everything else. Whichever
   * action notices first reloads the page once, onto the new build.
   */
  useReloadOnDeploy();

  const { spotlight, setSpotlight } = useSpotlight({ room, roomId, role, canModerate });

  /** The last grade reported, so a flapping connection does not spam writes. */
  const lastGrade = useRef<string | null>(null);

  const viewKey = `ibgram.studio.view.${roomId}`;
  const show = useCallback(
    (next: View) => {
      setOpened((was) => (was[next] ? was : { ...was, [next]: true }));
      setView(next);
      // For the tutor's own reload: their tab is where the class is.
      if (isTutor) remember(viewKey, next);
    },
    [isTutor, viewKey],
  );
  const tutorOn = useStage({ room, leads: isTutor, view, show, stage: stageRef });

  /** The tutor's board takes pictures through this once it has opened. */
  const boardPictures = useRef<BoardPictures | null>(null);
  /** A picture on its way to the board. A second press meanwhile would make a second page of it. */
  const putting = useRef(false);
  /**
   * A frame of a shared screen, or a photo from the chat, onto a new board
   * page after the open one. The tutor goes to the board, and the class with
   * them (`useStage`), and the page opens there to be written on.
   */
  const putOnBoard = useCallback(
    async (picture: Promise<Blob>, what: string) => {
      if (putting.current) {
        void picture.catch(() => undefined);
        setNotice("Still putting the last picture on the board…");
        return;
      }
      putting.current = true;
      const saying = `Putting the ${what.toLowerCase()} on the board…`;
      try {
        const name = `${what} · ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
        setNotice(saying);
        show("board");
        // On a narrow screen the chat is a sheet over the board: put away, as the board is what this is for.
        setRailOn((was) => (was.sheet ? { ...was, sheet: false } : was));
        const [blob, board] = await Promise.all([picture, boardOpens(boardPictures)]);
        await board.addPicturePage(blob, name);
        setNotice((now) => (now === saying ? null : now));
      } catch (error) {
        // The board's refusals are sentences for the tutor already.
        setNotice(error instanceof Error && error.message ? error.message : "The picture was not added. Try again.");
      } finally {
        putting.current = false;
      }
    },
    [show],
  );
  /** Only the tutor's room offers it: everybody else's board is for watching. */
  const putPictures = isTutor && canPublish ? putOnBoard : undefined;

  /** Into the room with this choice: from the "Go in" press, or a reload that skipped the check. */
  const goIn = useCallback(
    (chosen: PreflightDevices) => {
      devices.current = chosen;
      applyStoredTheme();
      const kept = isTutor ? recall(viewKey) : null;
      if (isStageView(kept)) show(kept);
      setLowBandwidth(chosen.video === false);
      setEntered(true);
    },
    [applyStoredTheme, isTutor, viewKey, show],
  );

  /**
   * A reload in the middle of a lesson goes straight back in, with what this
   * tab went in with. Decided in a callback a tick after mount, because only
   * the browser can read the entry and an old one runs the check after all.
   */
  useEffect(() => {
    if (entered || !returning) return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      const back = keptEntry<PreflightDevices>(sessionId, Date.now());
      if (back) goIn(back);
      else setKeptStale(true);
    });
    return () => {
      current = false;
    };
  }, [entered, returning, sessionId, goIn]);

  /**
   * The line warmed while the check is read — DNS, TLS and, on LiveKit Cloud,
   * the nearest region — so "Go in" spends its seconds on the lesson. Once: a
   * token handed over later is for a line that is already warm. It catches
   * its own failures, and a cold line still connects.
   */
  const warmed = useRef(false);
  useEffect(() => {
    if (!checking || warmed.current) return;
    warmed.current = true;
    void classRoom.prepareConnection(url, token);
  }, [checking, classRoom, url, token]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const snapshot = useCallback(() => {
    const all: Participant[] = [room.localParticipant, ...Array.from(room.remoteParticipants.values())];
    // A camera switched off is muted, not removed, and its track still holds
    // the last frame: shown, that is a face frozen mid-word.
    const shown = (participant: Participant, source: Track.Source) => {
      const publication = participant.getTrackPublication(source);
      return publication && !publication.isMuted ? publication.track : undefined;
    };
    const next = all.map((participant): Peer => {
      const video = shown(participant, Track.Source.ScreenShare) ?? shown(participant, Track.Source.Camera) ?? null;
      const audio = participant.getTrackPublication(Track.Source.Microphone);
      return {
        identity: participant.identity,
        name: participant.name || participant.identity,
        isLocal: participant === room.localParticipant,
        videoTrack: video ?? null,
        audioTrack: audio?.track ?? null,
        speaking: participant.isSpeaking,
        muted: audio ? audio.isMuted : true,
        quality: participant.connectionQuality,
        tutor: fromTutor(participant),
      };
    });
    // Somebody who has not changed keeps their old object, and a list in
    // which nobody changed is the old list, so React has nothing to redraw.
    // Most speaker updates are that: the voices shifted and no ring flipped.
    setPeers((was) => {
      const before = new Map(was.map((peer) => [peer.identity, peer]));
      const kept = next.map((peer) => {
        const old = before.get(peer.identity);
        return old && (Object.keys(peer) as Array<keyof Peer>).every((key) => old[key] === peer[key]) ? old : peer;
      });
      return kept.length === was.length && kept.every((peer, at) => peer === was[at]) ? was : kept;
    });
  }, [room]);

  /**
   * When the page's token reached this browser.
   *
   * An effect, and declared ahead of the connection effect, so a token handed
   * over later by `router.refresh()` — the waiting room letting somebody back
   * in — is timed from its own arrival in the same commit that connects it.
   */
  const issuedAt = useRef(0);
  useEffect(() => {
    issuedAt.current = Date.now();
  }, [token]);

  /** The Rejoin button's way into the ladder, which lives with the connection. */
  const rejoinNow = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!entered) return;
    let cancelled = false;

    /**
     * The ladder's state, local to this connection.
     *
     * `connected` is what makes a `Disconnected` a DROP: LiveKit raises the
     * same event when a `connect()` fails, and that failure belongs to the
     * attempt that made it, not to a second loop started beside the first.
     * `droppedAt` is set the moment LiveKit starts retrying, so its attempts
     * and ours spend one two-minute window between them rather than two.
     */
    let connected = false;
    let droppedAt: number | null = null;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    /**
     * The buttons, read back from what LiveKit holds, so they cannot claim a
     * microphone the tutor muted from their side, or a camera that was
     * unplugged mid-sentence.
     *
     * Not while LiveKit is between connections: it unpublishes and republishes
     * everything on the way back, and the buttons would flicker off and on.
     * Nor once this connection has gone, because its teardown unpublishes
     * everything before it says it is closing.
     */
    const readBack = () => {
      if (!connected || cancelled) return;
      if (room.state === ConnectionState.Reconnecting || room.state === ConnectionState.SignalReconnecting) return;
      const me = room.localParticipant;
      setMicOn(me.isMicrophoneEnabled);
      setCamOn(me.isCameraEnabled);
      setSharing(me.isScreenShareEnabled);
    };
    /** Once the event has run its course: LiveKit raises it before it has finished with the track. */
    const onLocalTrack = (_publication: TrackPublication, participant: Participant) => {
      if (participant === room.localParticipant) queueMicrotask(readBack);
    };
    const onMuted = (publication: TrackPublication, participant: Participant) => {
      // The SFU's mute leaves the microphone running and silences what goes
      // out; an unplugged one has ended. Neither is this person's own press.
      // Staff who mute a tutor say why themselves.
      if (
        !isTutor &&
        participant === room.localParticipant &&
        publication.source === Track.Source.Microphone &&
        held.current.mic &&
        !ownMute.current &&
        publication.track?.mediaStreamTrack.readyState === "live"
      ) {
        setNotice("Your tutor turned your microphone off.");
      }
      onLocalTrack(publication, participant);
    };
    const onAudio = () => setAudioBlocked(!room.canPlaybackAudio);

    const onState = (next: ConnectionState) => {
      setState(next);
      if (next === ConnectionState.Connected) {
        droppedAt = null;
        queueMicrotask(readBack);
      } else if (
        droppedAt === null &&
        (next === ConnectionState.Reconnecting || next === ConnectionState.SignalReconnecting)
      ) {
        droppedAt = Date.now();
      }
    };
    const onChanged = () => snapshot();

    /**
     * Connect, then the rest — on the way in and on every rejoin.
     *
     * NOTHING after `connect` may raise a connection error. `setName` used to
     * share its try, so a display name the SFU rejected rendered "Could not
     * connect" over a room the tutor was already in. The pre-flight's devices
     * are applied here rather than passed to the constructor, so a remembered
     * headset unplugged since costs that headset and not the lesson.
     *
     * Then what was chosen at the door comes on. A student's camera starts off
     * unless they turned it on there, looking at their own picture, so nobody's
     * bedroom appears on screen before they are ready. A rejoin or a breakout
     * puts back what was on when the line went or the class moved, not the
     * door's choice. A device that refuses says why, and the lesson goes on.
     */
    const join = async (credentials: { url: string; token: string }) => {
      await room.connect(credentials.url, credentials.token);
      if (cancelled) return;
      connected = true;
      attempts = 0;
      // A banner left by an earlier attempt — StrictMode's double mount, a
      // flaky first socket — must not sit over a room that now works.
      setError(null);
      setRejoin(null);
      setAudioBlocked(!room.canPlaybackAudio);
      await room.localParticipant.setName(displayName).catch(() => {});
      const chosen = devices.current;
      if (chosen?.cameraId) {
        await room.switchActiveDevice("videoinput", chosen.cameraId).catch(() => {});
      }
      if (chosen?.microphoneId) {
        await room.switchActiveDevice("audioinput", chosen.microphoneId).catch(() => {});
      }
      const back = restore.current;
      const want = back ?? {
        mic: chosen?.micOn === true,
        cam: chosen?.camOn === true && chosen.video !== false,
        share: false,
      };
      const me = room.localParticipant;
      if (canPublish && want.mic) {
        await me.setMicrophoneEnabled(true).catch((err: unknown) => setError(deviceRefusal(err, "microphone")));
      }
      if (canPublish && want.cam) {
        await me.setCameraEnabled(true).catch((err: unknown) => setError(deviceRefusal(err, "camera")));
      }
      // Usually refused: a browser opens its picker only for a press.
      if (canPublish && want.share) await me.setScreenShareEnabled(true, SHARE_PICKER).catch(() => {});
      if (cancelled) return;
      // Cleared only once it is back on, so a second drop mid-rejoin keeps it.
      restore.current = null;
      readBack();
      if (back) {
        const said = [
          back.mic && me.isMicrophoneEnabled ? "Microphone back on." : "",
          back.share && !me.isScreenShareEnabled ? "Press Share an app to show it again." : "",
        ];
        if (said.some(Boolean)) setNotice(said.filter(Boolean).join(" "));
      }
      snapshot();
    };

    /**
     * A token only the server can mint, or the screen its refusal calls for.
     *
     * Resolves null when the gate said no, having put that answer on screen;
     * rejects when there was no answer, which is just a failed attempt. An
     * outage on our side is a failed attempt too, not a verdict on the student.
     */
    const mint = async () => {
      const next = await rejoinStudioAction({ sessionId });
      if (next.ok) return next;
      if (next.reason === "no-provider" || next.reason === "provider-error" || next.reason === "not-migrated") {
        throw new Error(next.reason);
      }
      if (cancelled) return null;
      const plan = reconnectPlan({
        droppedAt: droppedAt ?? Date.now(),
        now: Date.now(),
        attempts,
        refusal: next.reason,
      });
      // `joinStudio`'s sentence rather than the plan's: it is the one a reload
      // of this page would have shown for the same refusal.
      setRejoin(
        plan.action === "wait"
          ? { kind: "waiting", message: next.message }
          : { kind: "refused", reason: next.reason, message: next.message },
      );
      return null;
    };

    /** One rung of `reconnectPlan`: wait as long as it says, then try on a fresh token. */
    const step = () => {
      const plan = reconnectPlan({ droppedAt: droppedAt ?? Date.now(), now: Date.now(), attempts });
      if (plan.action !== "retry") {
        setRejoin({ kind: "stopped", message: plan.message });
        return;
      }
      setRejoin({ kind: "retrying", message: plan.message });
      retry = setTimeout(() => {
        mint()
          .then((credentials) => (credentials && !cancelled ? join(credentials) : undefined))
          .catch((error: unknown) => {
            // A deploy is not a bad line: no number of retries brings the old
            // action back, and the reload rejoins on the new build.
            if (cancelled || reloadIfDeployed(error)) return;
            attempts += 1;
            step();
          });
      }, plan.delayMs);
    };

    rejoinNow.current = () => {
      clearTimeout(retry);
      // A fresh window: pressing Rejoin is a new decision to try, and somebody
      // who just pressed a button expects something to happen at once.
      droppedAt = Date.now();
      attempts = 0;
      step();
    };

    const onDisconnected = (reason?: DisconnectReason) => {
      const dropped = connected;
      connected = false;
      // What was on, for the rejoin to put back. A drop in the middle of a
      // rejoin keeps what the first one saw: the buttons have read off since.
      if (dropped) restore.current ??= { ...held.current };

      // LiveKit stops the local tracks when it closes a room for good, so the
      // buttons must stop claiming they are on.
      setMicOn(false);
      setCamOn(false);
      setSharing(false);
      snapshot();

      if (!dropped || reason === DisconnectReason.CLIENT_INITIATED) return;

      /**
       * A breakout closing is the recall, not the end of the lesson.
       *
       * `recallBreakoutsAction` ends every breakout room at the provider, so
       * that is how most of them close — and reporting it as "Your tutor ended
       * the class" swapped the room for a screen without `Breakout` on it, the
       * one component that would have taken them back. A breakout that drops
       * goes the same way: the server can re-mint the class token, and
       * `Breakout` puts them back in their group from the event stream.
       */
      if (breakout && reason !== DisconnectReason.PARTICIPANT_REMOVED) {
        window.location.href = `/studio/${sessionId}/`;
        return;
      }
      if (reason === DisconnectReason.ROOM_DELETED) {
        setEndedReason("Your tutor ended the class.");
        return;
      }
      if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
        setEndedReason("You were removed from this class.");
        return;
      }
      /**
       * The same person came in from another tab or device, and the SFU keeps
       * one of them. Rejoining by itself would take the room back from the
       * other screen, which would take it back again, for as long as both
       * stayed open — so this one waits to be asked.
       */
      if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
        setRejoin({
          kind: "stopped",
          message: "This class is open in another tab or on another device. Press Rejoin to bring it back here.",
        });
        return;
      }

      /**
       * Anything else is a line that went, and LiveKit has stopped trying —
       * because `reconnectPlan` ran out of window, or because the token it
       * held had expired, which it treats as final. The ladder carries on from
       * the same `droppedAt`, on a token only the server can mint.
       */
      droppedAt ??= Date.now();
      step();
    };

    /**
     * This person's grade, written at most once a minute as the worst the
     * line was in that minute.
     *
     * An unstable line flips its grade every few seconds, and every flip was a
     * write. The worst is what the record is for — how bad the class got — so
     * it is the one kept. A change after a quiet minute goes at once, so a
     * lesson that starts on a bad line has it on record straight away; a
     * minute that ends where the last report did writes nothing.
     */
    let lineNow: LineGrade | null = null;
    let worst: LineGrade | null = null;
    let gradeWait: ReturnType<typeof setTimeout> | undefined;
    const reportGrade = () => {
      gradeWait = undefined;
      const grade = worst;
      worst = null;
      if (!grade || grade === lastGrade.current) return;
      lastGrade.current = grade;
      // The line is still at its latest grade as the next minute opens.
      worst = lineNow;
      gradeWait = setTimeout(reportGrade, GRADE_REPORT_MS);
      // Reported, never scored against a tutor — it measures their ISP. It
      // exists so "the class was unwatchable" has evidence afterwards. This
      // browser's own WebRTC stats ride along: relayed or not, packets lost.
      const tracks = [room.localParticipant, ...room.remoteParticipants.values()].flatMap((person) =>
        [...person.trackPublications.values()].map((publication) => publication.track),
      );
      void sampleNetwork(tracks).then((network) =>
        reportGradeAction({ roomId, grade, ...(network ? { network } : {}) }),
      );
    };

    const onQuality = (quality: ConnectionQuality, participant: Participant) => {
      snapshot();
      if (participant !== room.localParticipant) return;
      lineNow = gradeOf(quality);
      if (!worst || GRADES.indexOf(lineNow) > GRADES.indexOf(worst)) worst = lineNow;
      if (!gradeWait) reportGrade();
    };

    room
      .on(RoomEvent.ConnectionStateChanged, onState)
      .on(RoomEvent.ParticipantConnected, onChanged)
      .on(RoomEvent.ParticipantDisconnected, onChanged)
      .on(RoomEvent.TrackSubscribed, onChanged)
      .on(RoomEvent.TrackUnsubscribed, onChanged)
      .on(RoomEvent.TrackMuted, onChanged)
      .on(RoomEvent.TrackUnmuted, onChanged)
      .on(RoomEvent.LocalTrackPublished, onChanged)
      .on(RoomEvent.LocalTrackUnpublished, onChanged)
      .on(RoomEvent.ActiveSpeakersChanged, onChanged)
      .on(RoomEvent.ConnectionQualityChanged, onQuality)
      .on(RoomEvent.Disconnected, onDisconnected)
      .on(RoomEvent.TrackMuted, onMuted)
      .on(RoomEvent.TrackUnmuted, onLocalTrack)
      .on(RoomEvent.LocalTrackPublished, onLocalTrack)
      .on(RoomEvent.LocalTrackUnpublished, onLocalTrack)
      .on(RoomEvent.AudioPlaybackStatusChanged, onAudio);

    void (async () => {
      try {
        /**
         * The page mints its token when it renders, and the pre-flight can sit
         * open for longer than that token lives. Presented anyway, it fails at
         * the handshake with a message blaming the student's internet, so a
         * stale one is swapped before it is ever tried. A breakout's token was
         * minted a moment ago.
         */
        const stale = !breakout && Date.now() - issuedAt.current > expiresIn * 1000 - TOKEN_MARGIN_MS;
        const credentials = stale ? await mint() : { url: live.url, token: live.token };
        if (credentials && !cancelled) await join(credentials);
      } catch (err) {
        if (cancelled || reloadIfDeployed(err)) return;
        /**
         * Only the CONNECTION can fail here, so there is one message — and a
         * button, because the fix is another attempt on a fresh token, not a
         * reload back through the pre-flight.
         *
         * It does not blame a device: `room.connect()` requests no media at
         * all. A real camera or microphone refusal happens when the button is
         * pressed, and it is reported there, where it is true.
         */
        console.error("[studio] could not connect:", err);
        setRejoin({
          kind: "stopped",
          message: "Could not connect to the classroom. Check your internet connection, then press Rejoin.",
        });
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(retry);
      clearTimeout(gradeWait);
      rejoinNow.current = null;
      // Off to another connection — a breakout, or a fresh token — and what
      // was on goes along.
      if (connected) restore.current ??= { ...held.current };
      // This effect's own listeners only. The panels and hooks below bind to
      // the same room and are still mounted; stripping theirs too would leave
      // the chat, the board and the spotlight deaf after a reconnect.
      room
        .off(RoomEvent.ConnectionStateChanged, onState)
        .off(RoomEvent.ParticipantConnected, onChanged)
        .off(RoomEvent.ParticipantDisconnected, onChanged)
        .off(RoomEvent.TrackSubscribed, onChanged)
        .off(RoomEvent.TrackUnsubscribed, onChanged)
        .off(RoomEvent.TrackMuted, onChanged)
        .off(RoomEvent.TrackUnmuted, onChanged)
        .off(RoomEvent.LocalTrackPublished, onChanged)
        .off(RoomEvent.LocalTrackUnpublished, onChanged)
        .off(RoomEvent.ActiveSpeakersChanged, onChanged)
        .off(RoomEvent.ConnectionQualityChanged, onQuality)
        .off(RoomEvent.Disconnected, onDisconnected)
        .off(RoomEvent.TrackMuted, onMuted)
        .off(RoomEvent.TrackUnmuted, onLocalTrack)
        .off(RoomEvent.LocalTrackPublished, onLocalTrack)
        .off(RoomEvent.LocalTrackUnpublished, onLocalTrack)
        .off(RoomEvent.AudioPlaybackStatusChanged, onAudio);
      void room.disconnect();
    };
    // `room`, `live.url` and `live.token` change together when somebody is
    // moved into a breakout or back: the cleanup leaves the room they were in
    // and this effect connects the one they are now in. `live.token` changes
    // alone when the waiting room lets somebody back in — its
    // `router.refresh()` re-runs `page.tsx`, which mints the token used here.
  }, [entered, room, breakout, live.url, live.token, expiresIn, sessionId, displayName, roomId, snapshot, canPublish, isTutor]);

  const toggleMic = useCallback(async () => {
    if (!canPublish) return;
    const next = !micOn;
    ownMute.current = true;
    try {
      await room.localParticipant.setMicrophoneEnabled(next);
      setMicOn(next);
      setError(null);
    } catch (err) {
      // The state is NOT advanced: the button must keep showing "Unmute" when
      // the microphone did not come on, or the tutor talks into a dead mic.
      setError(deviceRefusal(err, "microphone"));
    } finally {
      ownMute.current = false;
    }
    snapshot();
  }, [room, micOn, canPublish, snapshot]);

  const toggleCam = useCallback(async () => {
    if (!canPublish) return;
    const next = !camOn;
    // The bar hides the button in low-bandwidth mode; this is the `V` key.
    if (next && lowBandwidth) return;
    try {
      await room.localParticipant.setCameraEnabled(next);
      setCamOn(next);
      setError(null);
    } catch (err) {
      setError(deviceRefusal(err, "camera"));
    }
    snapshot();
  }, [room, camOn, canPublish, lowBandwidth, snapshot]);

  const toggleLowBandwidth = useCallback(async () => {
    const next = !lowBandwidth;
    setLowBandwidth(next);
    setAutoLowBandwidth(false);
    // Entering it stops a running camera, because the mode means none going
    // out either — and one waiting to come back after a drop. Leaving it
    // switches nothing on: the camera waits for its own button.
    if (next && restore.current) restore.current.cam = false;
    if (next && camOn) {
      await room.localParticipant.setCameraEnabled(false).catch(() => {});
      setCamOn(false);
      snapshot();
    }
  }, [room, lowBandwidth, camOn, snapshot]);

  /**
   * Low-bandwidth mode, entered by itself after fifteen seconds of a POOR line.
   *
   * Only ever entered, never left: the person turns video back on from the
   * bar, and the bar says it was switched for them. Audio is untouched. The
   * timer is cleared the moment the grade recovers, so a blip changes nothing.
   * The entry runs through a ref so the latest `toggleLowBandwidth` is used
   * without re-binding the listener — re-binding would reset the timer.
   */
  const enterLowBandwidthAuto = useRef<() => void>(() => {});
  useEffect(() => {
    enterLowBandwidthAuto.current = () => {
      if (lowBandwidth) return;
      void toggleLowBandwidth().then(() => setAutoLowBandwidth(true));
    };
  });
  useEffect(() => {
    if (!entered) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const onLocalQuality = (quality: ConnectionQuality, participant: Participant) => {
      if (participant !== room.localParticipant) return;
      // Lost is no line at all: the chip says Weak, and what comes in drops to
      // its lowest. The record keeps `gradeOf`'s word, and the timer below too.
      setLineGrade(quality === ConnectionQuality.Lost ? "poor" : gradeOf(quality));
      if (gradeOf(quality) !== "poor") return clear();
      timer ??= setTimeout(() => {
        timer = null;
        enterLowBandwidthAuto.current();
      }, POOR_LINE_MS);
    };
    room.on(RoomEvent.ConnectionQualityChanged, onLocalQuality);
    return () => {
      room.off(RoomEvent.ConnectionQualityChanged, onLocalQuality);
      clear();
    };
  }, [entered, room]);

  /**
   * The low-bandwidth ladder, applied to what this person RECEIVES
   * (`degradation.ts`): a fair line takes remote cameras to the middle layer
   * and a poor one to the lowest, low-bandwidth mode then unsubscribes them so the SFU stops sending
   * them, and no step ever touches a microphone. Re-checked whenever a track
   * is published or subscribed, because a camera switched on mid-lesson, or
   * every camera after a rejoin, arrives auto-subscribed at full quality. A
   * shared app keeps its full quality: it is the past paper on screen, which
   * is the lesson, not a face.
   */
  useEffect(() => {
    if (!entered) return;
    const level = degradeLevel({ lowBandwidth, grade: lineGrade });
    const apply = () => {
      for (const participant of room.remoteParticipants.values()) {
        for (const source of [Track.Source.Camera, Track.Source.Microphone, Track.Source.ScreenShare]) {
          const publication = participant.getTrackPublication(source);
          if (!publication) continue;
          const step = stepFor(
            { source, subscribed: publication.isDesired, layer: (publication.videoQuality !== undefined && LAYER_OF[publication.videoQuality]) || "high" },
            level,
          );
          if (step?.subscribe !== undefined) publication.setSubscribed(step.subscribe);
          if (step?.layer !== undefined) publication.setVideoQuality(QUALITY_OF[step.layer]);
        }
      }
    };
    apply();
    room.on(RoomEvent.TrackPublished, apply).on(RoomEvent.TrackSubscribed, apply);
    return () => {
      room.off(RoomEvent.TrackPublished, apply).off(RoomEvent.TrackSubscribed, apply);
    };
  }, [entered, room, lowBandwidth, lineGrade]);

  // Nearly every lesson opens the board, and it is a megabyte: fetched once the
  // call is up, unless the line is too weak to carry it beside the voices. A
  // student's waits for the page to be idle, so it never competes with the
  // room arriving; Safari has no idle callback and waits the tutor's delay.
  const connected = state === ConnectionState.Connected;
  useEffect(() => {
    if (!connected || lowBandwidth || (!isTutor && role !== "student")) return;
    if (!isTutor && typeof requestIdleCallback === "function") {
      const idle = requestIdleCallback(preloadBoard);
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(preloadBoard, PRELOAD_BOARD_MS);
    return () => clearTimeout(timer);
  }, [isTutor, role, connected, lowBandwidth]);

  /**
   * What a reload of this tab comes back in with (`keepEntry`): the buttons as
   * they stand, not the door's choice. Only while connected — during a drop
   * the buttons read off, and that is nobody's choice.
   */
  useEffect(() => {
    if (!entered || !connected) return;
    keepEntry(sessionId, { ...(devices.current ?? NOTHING_ON), micOn, camOn, video: !lowBandwidth }, Date.now());
  }, [entered, connected, sessionId, micOn, camOn, lowBandwidth]);

  const toggleShare = useCallback(async () => {
    if (!canPublish) return;
    const next = !sharing;
    try {
      /**
       * Share a WINDOW, not the whole desktop.
       *
       * A tutor sharing their entire screen in a lesson with a child exposes
       * their email, their other students' names in a tab title, and whatever
       * notification arrives mid-class. The browser owns the picker and we
       * cannot remove the "Entire screen" option — that is a deliberate
       * security boundary — but we can decide what it OFFERS FIRST and what it
       * leaves out.
       *
       * `selfBrowserSurface: "exclude"` drops this tab from the list, which
       * also removes the infinite mirror a tutor gets by sharing the classroom
       * into the classroom. `surfaceSwitching: "include"` lets them change
       * what is shared without stopping and restarting — the difference
       * between swapping a PDF mid-explanation and losing the thread.
       *
       * **The board does not need any of this.** It is already live on both
       * screens over the data channel; screen share is for the things that are
       * not ours — a PDF, a past paper in another app. The control says so.
       */
      await room.localParticipant.setScreenShareEnabled(next, SHARE_PICKER);
      setSharing(next);
      setError(null);
    } catch (err) {
      /**
       * Dismissing the picker is the ordinary case and gets no banner — a
       * tutor who changed their mind does not need telling.
       *
       * Anything else does: `NotAllowedError` here means the OS or the
       * browser refused screen capture outright, and on macOS that needs a
       * system setting the tutor will never guess at.
       */
      setSharing(false);
      if (err instanceof Error && err.name === "NotAllowedError" && !/dismiss|cancel/i.test(err.message)) {
        setError(
          "Your browser or operating system blocked screen sharing. Allow screen recording for this browser in your system settings, then try again.",
        );
      }
    }
    snapshot();
  }, [room, sharing, canPublish, snapshot]);

  /**
   * Keyboard shortcuts — §5.7.7's "command-rail parity with the console".
   *
   * *"Tutors teach 25 hours a week in this room; a UI that costs them two
   * seconds a click costs them an hour a month."*
   *
   * Deliberately single keys with no modifier, and deliberately **disabled
   * while typing**: the chat box, the expression field and the lesson note are
   * all in the same view, and a bare `m` that muted the microphone
   * mid-sentence would be unusable. `roomKey` is that rule, and the one that
   * leaves the board its own tool keys while the tutor draws.
   *
   * `d` is absent on purpose. Nothing destructive is one keystroke away —
   * ending a class is irreversible and keeps its confirmation.
   */
  useEffect(() => {
    if (!entered) return;

    const onKey = (event: KeyboardEvent) => {
      switch (roomKey(event)) {
        case "m":
          event.preventDefault();
          void toggleMic();
          break;
        case "v":
          event.preventDefault();
          void toggleCam();
          break;
        case "s":
          event.preventDefault();
          void toggleShare();
          break;
        case "1":
          show("people");
          break;
        case "2":
          show("board");
          break;
        case "3":
          show("maths");
          break;
        case "4":
          show("paper");
          break;
        case "5":
          show("iaee");
          break;
        case "c":
          reach("chat");
          break;
        case "d":
          reach("doubts");
          break;
        case "h":
          reach("hands");
          break;
        case "p":
          reach("polls");
          break;
        case "n":
          // Tutor-side rails are not reachable by key for anybody else: the
          // panels refuse too, but a shortcut that appears to work and then
          // shows nothing reads as a broken product.
          if (isTutor) reach("teach");
          break;
        case "w":
          if (isTutor) reach("ops");
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entered, toggleMic, toggleCam, toggleShare, show, reach, isTutor]);

  const leave = useCallback(async () => {
    await noteFlush.current?.();
    await room.disconnect();
    // A failure to note the time is no reason to keep somebody on a dead page.
    await leaveStudioAction({ roomId }).catch(() => undefined);
    // Left on purpose, so coming back is a new entry, through the check. Not
    // before now: until the call is down the buttons would write it back.
    forgetEntry(sessionId);
    window.location.href = role === "tutor" ? "/tutor/schedule/" : "/student/schedule/";
  }, [room, roomId, role, sessionId]);

  const endForAll = useCallback(async () => {
    if (!canModerate) return;
    // The board's last strokes are saved first: once the room is ended the
    // server refuses them, and the pagehide flush comes too late.
    await boardFlush.current?.().catch(() => undefined);
    await noteFlush.current?.();
    const ended = await endStudioAction({ roomId }).catch((failure) => {
      reloadIfDeployed(failure);
      return false;
    });
    if (!ended) {
      setError("The class could not be ended. Check your connection, then press End class again.");
      return;
    }
    await room.disconnect();
    forgetEntry(sessionId);
    window.location.href = "/tutor/schedule/";
  }, [room, roomId, canModerate, sessionId]);

  /**
   * Identity → display name, for every panel that shows one.
   *
   * Derived from the peers we already track rather than passed down from the
   * server: a name that came with the page would go stale the moment somebody
   * joins, and a panel would label their first message with an id.
   *
   * Remade only when somebody's name does, not on every new list of peers: a
   * new `nameOf` for each speaker drew the whole chat transcript again.
   */
  const roster = JSON.stringify(peers.map((peer) => [peer.identity, peer.isLocal ? "You" : peer.name]));
  const nameOf = useMemo(() => {
    const named = new Map(JSON.parse(roster) as Array<[string, string]>);
    return (identity: string) => named.get(identity) ?? "Someone";
  }, [roster]);

  /* ------------------------------------------------------------- pre-flight */

  if (!entered) {
    return (
      <main className="mx-auto w-full max-w-2xl px-4 py-6">
        {checking ? (
          <Preflight
            role={role}
            canPublish={canPublish}
            onDevices={(chosen) => {
              devices.current = chosen;
            }}
            onReport={(results) => {
              void savePreflightAction({ roomId, results });
            }}
            onEnter={() => {
              // Inside the press, the one moment a browser lets a page start
              // sound, so the class is heard as soon as it connects.
              void room.startAudio().catch(() => {});
              const chosen = devices.current ?? NOTHING_ON;
              keepEntry(sessionId, chosen, Date.now());
              goIn(chosen);
            }}
          />
        ) : (
          // Going straight back in: a line for the moment that takes, rather
          // than a check that would flash up and vanish. The server cannot see
          // the tab's storage, so it renders this line too.
          <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Opening the classroom…
          </p>
        )}
      </main>
    );
  }

  if (endedReason) {
    return (
      <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-4 text-center">
        <h1 className="text-xl font-semibold" style={{ color: "var(--ac-ink)" }}>
          {endedReason}
        </h1>
        <a
          href={role === "tutor" ? "/tutor/schedule/" : "/student/schedule/"}
          className="mx-auto mt-5 rounded-[var(--ac-radius-sm)] px-4 py-2 text-[length:var(--ac-text-sm)] font-semibold"
          style={{ background: "var(--ac-navy-500)", color: "#fff" }}
        >
          Back to my timetable
        </a>
      </main>
    );
  }

  /**
   * A rejoin the gate said no to gets the page's own screen for that answer.
   *
   * The same components `page.tsx` renders, with the same sentence from
   * `joinStudio`, so getting back in and coming in afresh cannot disagree. The
   * waiting room knocks, and its `router.refresh()` is what hands this
   * component a new token once the tutor lets them in.
   */
  if (rejoin?.kind === "refused") {
    return <Refused reason={rejoin.reason} message={rejoin.message} role={role} />;
  }
  if (rejoin?.kind === "waiting") {
    return (
      <WaitingRoom
        roomId={roomId}
        message={rejoin.message}
        reportSessionId={role === "student" ? sessionId : undefined}
      />
    );
  }

  /**
   * The tutor is the big tile, everybody else is a strip.
   *
   * Not "the active speaker is big". A lesson is not a meeting: the student
   * looks at the tutor almost the whole time, and a layout that swaps the main
   * tile every time somebody says "mm-hm" is actively distracting to learn
   * from. Screen share overrides it, because a shared past paper IS the lesson
   * at that moment — and an explicit spotlight overrides both, because a tutor
   * who pinned somebody meant it.
   */
  const sharer = peers.find((peer) => peer.videoTrack?.source === Track.Source.ScreenShare);
  const fallback = sharer ?? peers.find((peer) => !peer.isLocal) ?? peers[0] ?? null;
  const stage = spotlightStage(spotlight, peers, fallback);
  const strip = peers.filter((peer) => peer.identity !== stage?.identity);
  /** The tutor's shared app plays on People. Anybody on another tab is told, and goes there when they choose. */
  const tutorShares = !isTutor && Boolean(sharer?.tutor);
  /** Everybody but the tutor sees the tutor first over the board: the face they are there to watch. */
  const docked = isTutor ? peers : [...peers.filter((peer) => peer.tutor), ...peers.filter((peer) => !peer.tutor)];

  const RAILS: Array<{ key: Rail; label: string; news?: number }> = [
    { key: "chat", label: "Chat", news: panel.unread },
    { key: "doubts", label: "Doubts", news: panel.doubts },
    { key: "hands", label: "Hands", news: panel.hands },
    { key: "polls", label: "Polls", news: asked ? 1 : 0 },
    ...(isTutor
      ? ([
          { key: "teach" as const, label: "Teach" },
          { key: "ops" as const, label: "Ops" },
        ])
      : []),
  ];
  const news = RAILS.reduce((sum, item) => sum + (item.news ?? 0), 0);

  const topButton =
    "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold";
  const topStyle = { borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" };

  const VIEWS: Array<{ key: View; label: string }> = [
    { key: "people", label: "People" },
    { key: "board", label: "Board" },
    { key: "maths", label: "Graph" },
    { key: "paper", label: "Paper" },
    { key: "iaee", label: "IA / EE" },
  ];

  return (
    /**
     * `h-dvh` and `overflow-hidden`, not `min-h-[calc(100vh-4rem)]`.
     *
     * The old value subtracted a 4rem dashboard header that this route no
     * longer renders, so the room was always 4rem taller than the window and
     * the page scrolled vertically. `dvh` rather than `vh` because mobile
     * browsers shrink the viewport when their toolbar appears, and `vh` leaves
     * the controls under it.
     *
     * `min-w-0` on the flex children below is the other half. A flex item
     * defaults to `min-width: auto`, which means it refuses to shrink below
     * its content — so Excalidraw and the page rail pushed the row wider than
     * the window and produced the horizontal scrollbar.
     */
    <main
      data-studio-theme={theme}
      className={`flex h-dvh w-full flex-col overflow-hidden ${isFullscreen ? "gap-2 p-2" : "gap-3 px-3 py-3 sm:px-4"} ${
        isFullscreen ? "fixed inset-0 z-50" : ""
      }`}
      style={{ background: "var(--ac-canvas)", color: "var(--ac-ink)" }}
    >
      {/* The browser is holding the class's sound until this page is touched:
          a reload straight back in, or a phone that slept. Full width and
          first, because a lesson nobody can hear is no lesson at all. */}
      {audioBlocked && (
        <button
          type="button"
          onClick={() => void room.startAudio().catch(() => {})}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] px-4 text-[length:var(--ac-text-sm)] font-semibold"
          style={{ background: "var(--ac-navy-500)", color: "#fff" }}
        >
          <Volume2 aria-hidden size={18} />
          Tap to hear the class
        </button>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-[var(--ac-radius-sm)] border p-3 text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
        >
          {error}
        </p>
      )}

      {state === ConnectionState.Reconnecting && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] border p-2 text-center text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
        >
          Reconnecting — stay on this page. Your place in the class is held.
        </p>
      )}

      {notice && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] border p-2 text-center text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-ink)" }}
        >
          {notice}
        </p>
      )}

      {/* The rejoin ladder, once LiveKit has stopped trying by itself. The
          button appears only when the ladder has stopped too, because a
          button during an automatic retry invites two attempts at once. */}
      {(rejoin?.kind === "retrying" || rejoin?.kind === "stopped") && (
        <div
          role={rejoin.kind === "stopped" ? "alert" : "status"}
          className="flex flex-wrap items-center justify-center gap-3 rounded-[var(--ac-radius-sm)] border p-2 text-center text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
        >
          <span>{rejoin.message}</span>
          {rejoin.kind === "stopped" && (
            <button
              type="button"
              onClick={() => rejoinNow.current?.()}
              className="min-h-11 rounded-[var(--ac-radius-sm)] px-4 font-semibold"
              style={{ background: "var(--ac-navy-500)", color: "#fff" }}
            >
              Rejoin
            </button>
          )}
        </div>
      )}

      {/* The admit queue for a tutor, the waiting state for a student. It
          renders nothing once everybody expected is in the room. */}
      <Lobby
        room={room}
        roomId={roomId}
        role={role}
        canModerate={canModerate}
        connected={connected}
      />

      {/**
       * Breakouts, for EVERYBODY and exactly once.
       *
       * This used to sit inside the tutor's Ops rail, which meant a student
       * never mounted it — and the component a student never mounts is the
       * one that notices they have been assigned a group and asks for their
       * token. The whole feature was tutor-only by accident of placement.
       *
       * So it lives here beside the lobby: one mount, because two would poll
       * twice and ask for two tokens, and above the stage because an open
       * breakout's countdown is something everybody in the room has to see.
       * Like the lobby, it renders nothing when there is nothing to say.
       */}
      <Breakout
        room={room}
        roomId={roomId}
        role={role}
        participantCount={peers.length}
        quiet={isFullscreen}
        onEnterBreakout={({ token: breakoutToken, url: breakoutUrl }) =>
          setBreakout({ token: breakoutToken, url: breakoutUrl })
        }
        onRecall={() => {
          // Somebody who never left needs no bringing back: a student who
          // stayed in the class while the others were split would otherwise
          // be reloaded by an event that never moved them.
          if (!breakout) return;
          /**
           * A full navigation, deliberately — unlike entering.
           *
           * The class token this page was rendered with lives
           * `TOKEN_TTL_SECONDS` (five minutes) and a breakout may run for
           * thirty, so by the time everybody is called back it has expired.
           * Only the server can mint another, so coming back is a re-render
           * of the route rather than a reconnect with what we still hold.
           */
          window.location.href = `/studio/${sessionId}/`;
        }}
      />

      <div className={isFullscreen ? "hidden" : "flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap"}>
        {/* Scrolls rather than wraps. Wrapping pushed a second row of tabs in
            and stole height from the stage on exactly the narrow screens that
            could least afford it. On a phone the tabs have the first row to
            themselves and the buttons go under them: beside the connection
            and the Chat button there was room for one tab. */}
        <div
          role="tablist"
          aria-label="Classroom view"
          className="flex min-w-0 basis-full items-center gap-2 overflow-x-auto [scrollbar-width:none] sm:flex-1 [&::-webkit-scrollbar]:hidden"
        >
        {VIEWS.map((item) => (
          <button
            key={item.key}
            role="tab"
            type="button"
            onClick={() => show(item.key)}
            aria-selected={view === item.key}
            className="min-h-11 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
            style={{
              borderColor: view === item.key ? "var(--ac-navy-500)" : "var(--ac-line)",
              background: view === item.key ? "var(--ac-navy-500)" : "var(--ac-surface)",
              color: view === item.key ? "#fff" : "var(--ac-ink)",
            }}
          >
            {item.label}
          </button>
        ))}
        </div>

        <LineChip grade={lineGrade} />

        {/* The shortcuts, one press away instead of a line of small print
            under the stage on every screen of every lesson. */}
        <details
          className="relative hidden shrink-0 sm:block"
          // A floating list, so it goes when focus does, or on Esc; it stayed over the board until clicked again.
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }}
        >
          <summary
            className={`${topButton} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
            style={topStyle}
            title="Keyboard shortcuts"
          >
            <Keyboard aria-hidden size={16} />
            <span className="hidden md:inline">Shortcuts</span>
          </summary>
          <div
            className="absolute right-0 top-full z-40 mt-1 w-72 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-xs)] shadow-xl"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
          >
            <ul className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
              {[
                ["M", "mute / unmute"],
                ["V", "video on / off"],
                ["S", "share an app"],
                ["1–5", "people, board, graph, paper, IA/EE"],
                ["C D H P", "chat, doubts, hands, polls"],
                ...(isTutor
                  ? [["N", "lesson notes"], ["W", "ops"], ["K", "laser pointer, while you draw"], ["[  ]", "previous / next board page"], ["Alt 1–9", "drop in a template"]]
                  : []),
                // Everybody else's laser is the board's own button, and Esc puts it down first.
                ["Esc", isTutor || !canPublish ? "exit full screen" : "put the laser down, exit full screen"],
              ].map(([key, what]) => (
                <li key={key} className="contents">
                  <kbd className="ac-num font-semibold" style={{ color: "var(--ac-ink)" }}>{key}</kbd>
                  <span>{what}</span>
                </li>
              ))}
            </ul>
            {isTutor && (
              <p className="mt-2 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
                While you draw, the number keys and V, S, D, H and P pick board tools instead. M, C, N and W always work.
              </p>
            )}
          </div>
        </details>

        <button
          type="button"
          onClick={toggleFullscreen}
          aria-pressed={isFullscreen}
          title="Full screen: this tab fills the display"
          className={topButton}
          style={topStyle}
        >
          <Maximize2 aria-hidden size={16} />
          <span className="hidden sm:inline">Full screen</span>
        </button>

        {wide ? (
          <button
            type="button"
            onClick={() => setRailOpen(!railOpen)}
            aria-expanded={railOpen}
            aria-controls="studio-side-panel"
            title={railOpen ? "Hide the panel and give the width to the board" : "Show chat, hands and polls"}
            className={topButton}
            style={topStyle}
          >
            {railOpen ? <PanelRightClose aria-hidden size={16} /> : <PanelRightOpen aria-hidden size={16} />}
            <span className="hidden sm:inline">{railOpen ? "Hide panel" : "Show panel"}</span>
            {!railOpen && <News count={news} />}
          </button>
        ) : (
          // Every count the panel holds, on the one button that opens it: on a
          // phone the board has the screen until somebody asks for the chat.
          <button
            ref={chatButton}
            type="button"
            onClick={(event) => (railOpen ? closeSheet() : reach(rail, event.currentTarget))}
            aria-expanded={railOpen}
            aria-controls="studio-side-panel"
            title="Chat, doubts, hands and polls"
            className={topButton}
            style={topStyle}
          >
            <MessageSquare aria-hidden size={16} />
            Chat
            {!railOpen && <News count={news} />}
          </button>
        )}

        <button
          type="button"
          onClick={flipTheme}
          title={theme === "dark" ? "Switch to the light room" : "Switch to the dark room"}
          className={topButton}
          style={topStyle}
        >
          {/* The word beside the icon: shape never carries meaning alone. */}
          {theme === "dark" ? <Moon aria-hidden size={16} /> : <Sun aria-hidden size={16} />}
          <span className="hidden sm:inline">{theme === "dark" ? "Dark" : "Light"}</span>
        </button>
      </div>

      {/* In the flow, so it covers nothing anybody is reading. Nobody is moved
          to a shared app: "Watch" is their own press, so somebody copying
          from the board or writing on the stage finishes first. */}
      {tutorShares && view !== "people" && (
        <p
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 rounded-[var(--ac-radius-sm)] border px-3 text-center text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-ink)" }}
        >
          {role === "student" ? "Your tutor" : "The tutor"} is sharing an app.
          <button
            type="button"
            onClick={() => show("people")}
            className="min-h-11 px-2 font-semibold underline"
            style={{ color: "var(--ac-navy-700)" }}
          >
            Watch
          </button>
        </p>
      )}
      {/* Not while the tutor shares: the app is where their attention is, whatever tab they left open. */}
      {tutorOn && tutorOn !== view && !tutorShares && (
        <p
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 rounded-[var(--ac-radius-sm)] border px-3 text-center text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-ink)" }}
        >
          {role === "student" ? "Your tutor" : "The tutor"} is {TUTOR_IS[tutorOn]}.
          <button
            type="button"
            onClick={() => show(tutorOn)}
            className="min-h-11 px-2 font-semibold underline"
            style={{ color: "var(--ac-navy-700)" }}
          >
            Go there
          </button>
        </p>
      )}

      {/* Below `lg` this column scrolls and the stage keeps 55dvh: on a 360x740
          phone the side panel, the hint and three rows of controls otherwise
          left the stage ~80px, which the board's page rail used up, so a
          student on a phone had a board of zero height. Controls stay pinned.
          The side panel is a sheet over the board there now, out of the column. */}
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3 overflow-y-auto lg:flex-row lg:overflow-visible">
        {/* ------------------------------------------------------- the stage */}
        <div
          ref={stageRef}
          className="relative flex min-h-[55dvh] min-w-0 flex-1 flex-col gap-2 lg:min-h-0"
        >
          {/**
           * The faces, while the lesson is on something else.
           *
           * Without this a tutor who opens the board cannot see their student
           * at all — they are drawing at somebody they have stopped watching,
           * which is the one thing a video classroom exists to prevent. The
           * People view still gives everybody a full tile; this is the row
           * that keeps a face on screen the rest of the time.
           *
           * Hidden when there is nobody else in the room, so a tutor waiting
           * alone is not staring at a strip of their own head.
           */}
          {/**
            * The faces, FLOATING over the board in a dock that can be moved
            * (`VideoDock`). The local tile is included. A tutor alone in the
            * room before the student arrives otherwise has no way to tell
            * their camera is working, and finds out when somebody says "I
            * cannot see you".
            *
            * In full screen the essentials ride along, with a word on each:
            * the microphone, the camera, a hand, the chat, the clock and the
            * way out, because the bars those live on are put away.
            */}
          <VideoDock
            peers={view === "people" ? [] : docked}
            board={view === "board"}
            controls={
              isFullscreen && (
                <>
                  {canPublish && (
                    <Quick label={micOn ? "Mute" : "Unmute"} on={micOn} onClick={() => void toggleMic()}>
                      {micOn ? <Mic aria-hidden size={16} /> : <MicOff aria-hidden size={16} />}
                    </Quick>
                  )}
                  {canPublish && !lowBandwidth && (
                    <Quick label={camOn ? "Stop video" : "Start video"} on={camOn} onClick={() => void toggleCam()}>
                      {camOn ? <Video aria-hidden size={16} /> : <VideoOff aria-hidden size={16} />}
                    </Quick>
                  )}
                  {isTutor ? (
                    <Quick
                      label="Hands"
                      toggle
                      on={railOpen && rail === "hands"}
                      news={panel.hands}
                      onClick={() => (railOpen && rail === "hands" ? setRailOpen(false) : reach("hands"))}
                    >
                      <Hand aria-hidden size={16} />
                    </Quick>
                  ) : (
                    canPublish && (
                      <Quick label={panel.handUp ? "Lower hand" : "Raise hand"} on={panel.handUp} onClick={toggleHand}>
                        <Hand aria-hidden size={16} />
                      </Quick>
                    )
                  )}
                  <Quick
                    label="Chat"
                    toggle
                    on={railOpen && rail === "chat"}
                    news={panel.unread}
                    onClick={() => (railOpen && rail === "chat" ? setRailOpen(false) : reach("chat"))}
                  >
                    <MessageSquare aria-hidden size={16} />
                  </Quick>
                  {startsAt !== undefined && endsAt !== undefined && <LessonClock startsAt={startsAt} endsAt={endsAt} short />}
                  {/* The board's own row has this button; no other tab does, and an iPhone has no Esc. */}
                  {view !== "board" && (
                    <Quick label="Exit full screen" onClick={toggleFullscreen}>
                      <Minimize2 aria-hidden size={16} />
                    </Quick>
                  )}
                  <Quick label="Leave" onClick={() => void leave()}>
                    <LogOut aria-hidden size={16} />
                  </Quick>
                </>
              )
            }
          />
          {/* The tutor draws; everybody else watches. A student or parent sees
              every stroke live (and catches up on arrival) but gets no tools —
              the board is the tutor's working, not a shared scribble pad. */}
          {/* Each panel below breaks on its own (`PanelBoundary`): the room,
              its sound and its pictures carry on around it. */}
          {opened.board && (
            <div className={view === "board" ? "min-h-0 flex-1" : "hidden"}>
              <PanelBoundary>
                <MemoBoard
                  room={room}
                  roomId={roomId}
                  sessionId={sessionId}
                  canDraw={isTutor && canPublish}
                  canPublish={canPublish}
                  canPoint={role === "student" && canPublish}
                  fullscreen={fullscreenControl}
                  flushRef={boardFlush}
                  picturesRef={boardPictures}
                />
              </PanelBoundary>
            </div>
          )}

          {/* These two listen from the start, like Polls: a curve or a question
              sent before somebody had opened the tab never reached them. */}
          <div className={view === "maths" ? "min-h-0 flex-1" : "hidden"}>
            <PanelBoundary>
              <MemoMathsBoard room={room} canEdit={canPublish} shown={Boolean(opened.maths)} />
            </PanelBoundary>
          </div>

          <div className={view === "paper" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
            <PanelBoundary>
              <MemoPastPaper room={room} roomId={roomId} role={role} canModerate={canModerate} shown={Boolean(opened.paper)} />
            </PanelBoundary>
          </div>

          {/* Mounted once opened, like the board: the draft lives in component
              state between saves, and remounting would drop whatever has been
              typed since the last broadcast. */}
          {opened.iaee && (
            <div className={view === "iaee" ? "min-h-0 flex-1" : "hidden"}>
              <PanelBoundary>
                <MemoIaEeDocument
                  room={room}
                  roomId={roomId}
                  canEdit={canPublish && (role === "tutor" || role === "student")}
                  canRestore={canModerate}
                />
              </PanelBoundary>
            </div>
          )}

          <div className={`min-h-0 flex-1 flex-col gap-3 lg:flex-row ${view === "people" ? "flex" : "hidden"}`}>
            <PanelBoundary>
              <div className="relative min-h-0 flex-1">
                {stage ? (
                  <>
                    <MemoVideoTile peer={stage} stage />
                    {/**
                     * Annotation sits ON the stage, and only while somebody is
                     * sharing. *"Pointing at a PDF is half the job."* Outside a
                     * share there is nothing to annotate and the layer would
                     * only be something to click through.
                     *
                     * Its own boundary, because these tiles play the class's
                     * sound: a broken drawing layer must not silence it.
                     *
                     * The tutor's "Put on the board" only while the stage shows
                     * the share itself, not a camera spotlit over it.
                     */}
                    {sharer && (
                      <PanelBoundary>
                        <Annotate
                          room={room}
                          canAnnotate={canPublish}
                          onPutOnBoard={stage.videoTrack?.source === Track.Source.ScreenShare ? putPictures : undefined}
                        />
                      </PanelBoundary>
                    )}
                  </>
                ) : (
                  <div
                    className="flex h-full min-h-[40vh] items-center justify-center rounded-[var(--ac-radius)] border"
                    style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                  >
                    <p className="px-6 text-center text-[length:var(--ac-text-base)]" style={{ color: "var(--ac-ink-2)" }}>
                      {state === ConnectionState.Connected
                        ? "Waiting for the other person to arrive. They can see that you are here."
                        : "Connecting you to the classroom…"}
                    </p>
                  </div>
                )}
              </div>

              {strip.length > 0 && (
                <div className="flex gap-3 overflow-x-auto lg:w-56 lg:flex-col lg:overflow-y-auto">
                  {strip.map((peer) => (
                    <MemoVideoTile key={peer.identity} peer={peer} />
                  ))}
                </div>
              )}
            </PanelBoundary>
          </div>
        </div>

        {/* --------------------------------------------------- the side rail */}
        <aside
          id="studio-side-panel"
          ref={sheetRef}
          // `hidden` rather than unmounted: the chat holds the lesson
          // transcript, and dropping it to reclaim width would quietly delete
          // the evidence that replaces a recording. Below `lg` it is the same
          // element, laid over the bottom of the board as a sheet, so nothing
          // in it remounts and no frame is missed as the screen turns.
          role={wide ? undefined : "dialog"}
          aria-label={wide ? undefined : "Side panel"}
          tabIndex={wide ? undefined : -1}
          className={`${railOpen ? "flex" : "hidden"} min-h-0 min-w-0 flex-col gap-2 overflow-hidden ${
            wide
              ? "w-96 shrink-0"
              : "fixed inset-x-0 bottom-0 z-40 max-h-[70dvh] rounded-t-[var(--ac-radius)] border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-2xl outline-none"
          }`}
          style={wide ? undefined : { borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        >
          <div className="flex w-full min-w-0 shrink-0 items-center gap-1">
          {/* Evenly spread across the rail, so the row's edges are the panel's
              edges. Each tab still refuses to shrink below its label
              (`min-w-fit`); on a phone too narrow for all of them the row
              scrolls rather than clipping a word. */}
          <div
            role="tablist"
            aria-label="Side panel"
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {RAILS.map((item) => (
              <button
                key={item.key}
                role="tab"
                type="button"
                onClick={() => setRail(item.key)}
                aria-selected={rail === item.key}
                className="min-h-11 min-w-fit flex-1 whitespace-nowrap rounded-[var(--ac-radius-sm)] border px-2 text-center text-[length:var(--ac-text-xs)] font-semibold"
                style={{
                  borderColor: rail === item.key ? "var(--ac-navy-500)" : "var(--ac-line)",
                  background: rail === item.key ? "var(--ac-navy-50)" : "var(--ac-surface)",
                  color: rail === item.key ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
                }}
              >
                {item.label}
                {/* Not on the one being read. */}
                {!(railOpen && rail === item.key) && <News count={item.news ?? 0} />}
              </button>
            ))}
          </div>
          {!wide && (
            <button
              type="button"
              onClick={closeSheet}
              aria-label="Close"
              title="Close"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--ac-radius-sm)] border"
              style={topStyle}
            >
              <X aria-hidden size={18} />
            </button>
          )}
          </div>

          {/**
           * The chat is ALWAYS mounted, on every tab.
           *
           * Unmounting it would drop the transcript every time somebody opened
           * another panel — and the transcript is the evidence §5.7.8 puts in
           * place of a recording, so losing it on a tab change would quietly
           * defeat the whole substitution.
           */}
          {/* `flex-1`, so the panel fills the rail instead of sitting short
              with dead space beneath it — which is what it did at desktop
              height, and read as a broken layout rather than an empty chat. */}
          <div
            // `flex-col`, not `flex`. In a row the cross axis is vertical, so
            // the panel stretched to full HEIGHT and sized to content for
            // width — which left a gap down the right of the rail. In a column
            // the cross axis is horizontal and it fills the width instead.
            // On the sheet it starts a good height and grows with the thread up
            // to the sheet's own limit, rather than opening as a sliver.
            className={`flex-1 ${wide ? "min-h-0" : "min-h-[40dvh]"} ${
              rail === "chat" || rail === "doubts" ? "flex flex-col" : "hidden"
            }`}
          >
            {/* One boundary per panel, so a broken poll does not take the chat with it. */}
            <PanelBoundary>
              <MemoSidePanel
                room={room}
                roomId={roomId}
                role={role}
                canPublish={canPublish}
                nameOf={nameOf}
                tab={rail === "doubts" ? "doubts" : "chat"}
                shown={railOpen}
                onState={setPanel}
                handRef={handRef}
                lostRef={lostRef}
                onPutOnBoard={putPictures}
              />
            </PanelBoundary>
          </div>

          {/* Same reasoning as Polls: a raised hand arrives as a frame, and an
              unmounted listener cannot receive it. */}
          {rail === "hands" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <PanelBoundary>
                <HandQueue
                  room={room}
                  roomId={roomId}
                  role={role}
                  canModerate={canModerate}
                  participants={peers}
                  spotlight={spotlight}
                  onSpotlight={setSpotlight}
                  keysOn={railOpen}
                />
              </PanelBoundary>
            </div>
          )}

          {/**
            * MOUNTED ALWAYS, hidden when another rail is open.
            *
            * It used to be `{rail === "polls" && <Polls/>}`, which unmounts the
            * component and with it its `RoomEvent.DataReceived` listener. A
            * poll fired while the student happened to be on Chat was not
            * "missed and shown later" — it was never received, and could not
            * be, because the frame is the only copy. The tutor saw one answer
            * from a class of four and concluded nobody was paying attention.
            *
            * The same reasoning the chat panel already relies on: a listener
            * that is not mounted is a message that does not exist.
            */}
          <div className={`min-h-0 flex-1 flex-col overflow-y-auto ${rail === "polls" ? "flex" : "hidden"}`}>
            <PanelBoundary>
              <MemoPolls
                room={room}
                roomId={roomId}
                role={role}
                canModerate={canModerate}
                keysOn={railOpen && rail === "polls"}
                onAsked={onAsked}
              />
            </PanelBoundary>
          </div>

          {/**
           * Written during the lesson, not after.
           *
           * *"A note written in the last two minutes of class is worth ten
           * written from memory that evening."* Attendance sits beside it
           * because the two are the end of every lesson, and the recap is
           * assembled from both.
           */}
          {isTutor && rail === "teach" && (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
              <PanelBoundary>
                <InRoomNote roomId={roomId} sessionId={sessionId} role={role} flushRef={noteFlush} />
                <AttendanceConfirm roomId={roomId} sessionId={sessionId} role={role} />
                <Recap roomId={roomId} sessionId={sessionId} role={role} />
              </PanelBoundary>
            </div>
          )}

          {/* Breakouts are NOT here any more — they are above the stage, for
              everybody. This rail is the private channel only. */}
          {isTutor && rail === "ops" && (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
              <PanelBoundary>
                <Whisper roomId={roomId} role={role} />
              </PanelBoundary>
            </div>
          )}
        </aside>
      </div>

      {/* In full screen only what the dock does not carry stays: the class
          timer, the tutor's "got it" line and a student's Got it and I'm lost.
          The same bar, so a running timer and its listener carry on. */}
      <MemoControls
        compact={isFullscreen}
        canPublish={canPublish}
        canModerate={canModerate}
        micOn={micOn}
        camOn={camOn}
        sharing={sharing}
        connected={connected}
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onToggleShare={toggleShare}
        onToggleHand={isTutor ? undefined : toggleHand}
        handUp={panel.handUp}
        lowBandwidth={lowBandwidth}
        autoLowBandwidth={autoLowBandwidth}
        onToggleLowBandwidth={toggleLowBandwidth}
        onLeave={leave}
        onEndForAll={endForAll}
        startsAt={startsAt}
        endsAt={endsAt}
        room={room}
        role={role}
        onLost={role === "student" ? sayLost : undefined}
      />
    </main>
  );
}

/**
 * This person's own line, in a word, with what it means on hover or focus.
 *
 * Their own, because the tiles already mark a weak line on anybody else's. A
 * button, so a keyboard can reach the explanation and a tap on a phone opens it.
 */
function LineChip({ grade }: { grade: LineGrade }) {
  const { word, Icon, tone, why } = LINE[grade];
  return (
    <div className="group relative shrink-0">
      <button
        type="button"
        aria-describedby="studio-line-why"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: tone }}
      >
        <Icon aria-hidden size={16} />
        <span className="sr-only">Connection: </span>
        {word}
      </button>
      <p
        id="studio-line-why"
        role="tooltip"
        className="pointer-events-none absolute left-0 top-full z-40 mt-1 hidden w-64 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-xs)] shadow-xl group-focus-within:block group-hover:block"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
      >
        {why}
      </p>
    </div>
  );
}

/** How many there are to look at, beside the word they belong to. */
function News({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      className="ac-num ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full px-1 text-[length:var(--ac-text-xs)] leading-5"
      style={{ background: "var(--ac-navy-500)", color: "#fff" }}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> new</span>
    </span>
  );
}

/**
 * A button over the stage in full screen, where the bars are put away. Its word
 * shows beside the icon: over a busy board an icon alone is a guess at which is
 * the microphone and which is the way out.
 */
function Quick({
  label,
  on,
  toggle,
  news = 0,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  /** As Controls' Button: pressed is said only where the label does not flip. */
  toggle?: boolean;
  news?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={toggle ? Boolean(on) : undefined}
      aria-label={news > 0 ? `${label}, ${news} new` : undefined}
      title={label}
      className="relative inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[length:var(--ac-text-xs)] font-semibold shadow-md"
      style={{
        borderColor: on ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: on ? "var(--ac-navy-500)" : "var(--ac-surface)",
        color: on ? "#fff" : "var(--ac-ink)",
      }}
    >
      {children}
      {label}
      {news > 0 && (
        <span
          aria-hidden
          className="ac-num absolute -right-1 -top-1 inline-flex min-w-5 items-center justify-center rounded-full border px-1 text-[length:var(--ac-text-xs)] leading-[1.125rem]"
          style={{ background: "var(--ac-navy-500)", borderColor: "var(--ac-surface)", color: "#fff" }}
        >
          {news > 99 ? "99+" : news}
        </span>
      )}
    </button>
  );
}

export type { Peer, LocalTrackPublication, RemoteParticipant, RemoteTrack, RemoteTrackPublication };
