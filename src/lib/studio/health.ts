import "server-only";

/**
 * Is the media plane up, and what is in it right now.
 *
 * Phase 11's platform line: "Shipping a media plane with no way to see it
 * failing is how you find out from a parent." Everything else in the console
 * reads this box — pm2, Postgres, nginx, SES. The SFU is the one moving part
 * that lives somewhere else entirely, and until this file existed the only
 * evidence that it was working was a tutor not complaining.
 *
 * ## It reads two different things, and keeps them apart
 *
 * **The SFU**, over LiveKit's REST API: which rooms exist, how many people are
 * in them, how many are actually publishing. This is the live truth and it is
 * the thing that can be unreachable.
 *
 * **`StudioParticipant.connectionGrade`**, from Postgres: how the link felt to
 * the people who were in those rooms, as their own clients measured it. This
 * is historical and it is the thing that can be unmigrated.
 *
 * They fail independently, so they are two `Maybe`s rather than one. A console
 * that hides a week of recorded room health because LiveKit happened to be
 * slow for 2.5 seconds has thrown away the half that was still readable.
 *
 * ## `connectionGrade` is room health, never tutor performance
 *
 * The column's own schema comment says it: "Reported, never scored against a
 * tutor: this measures their ISP, not their teaching." So this module
 * aggregates it and never groups it by tutor, never joins to a tutor, and
 * never returns a per-person figure. There is deliberately no shape here that
 * a later "worst tutors by connection" list could be built from without
 * writing a new query — the absence is the safeguard.
 *
 * ## Relay share and packet loss come from the browsers
 *
 * §5.6's wording asks for them. LiveKit's server API does not carry either:
 * `Room` exposes participant and publisher counts, and `ParticipantInfo`
 * exposes `state`, `region`, `isPublisher` and tracks — no ICE candidate type,
 * no loss counters. Both are client-side WebRTC statistics, so each browser
 * reads its own `getStats()` and sends them with its grade
 * (`network-stats.ts`, `StudioParticipant.relayed` / `packetLossPercent`).
 * `loadNetworkHealth` folds them platform-wide, and says "not reported"
 * rather than 0% when no browser has sent any — a fabricated 0% relay share
 * would be worse than an honest omission. `settling` stays the server's own
 * signal for a stalled ICE negotiation.
 *
 * ## Nothing here writes, and nothing here throws
 *
 * Every public function returns a reason instead of raising. `DATABASE_URL` is
 * the live production database and this is a SELECT; the LiveKit calls are
 * `listRooms` and `listParticipants`, both reads. A health panel that takes
 * the console down is worse than no health panel.
 */

import { prisma } from "@/lib/db";

import { isStudioNotMigrated } from "./provision";
import { providerRoomName, providerStatus, readProviderConfig, ensureProviderConfig } from "./provider";

/**
 * The same shape `src/app/admin/_lib/platform-admin.ts` uses, redeclared.
 *
 * Importing it would pull the admin module graph — `server-only`,
 * `requireCapability`, the whole console — into `src/lib/studio`, which is
 * also imported by the classroom and by plain node scripts. Two lines of
 * structural type is the cheaper half of that trade, and `Degradable` in the
 * platform console accepts this structurally.
 */
export type Degraded = { ok: false; reason: string };
export type Loaded<T> = { ok: true } & T;
export type Maybe<T> = Loaded<T> | Degraded;

/* ------------------------------------------------------------------- the SFU */

/**
 * LiveKit's `ParticipantInfo.State`, as numbers.
 *
 * Mirrored rather than imported: importing the enum drags
 * `@livekit/protocol`'s protobuf runtime into every module that touches this
 * file, which is the exact cost `provider.ts` imports the SDK lazily to avoid.
 * Four integers from a wire format are not going to be renumbered — doing so
 * would break every deployed LiveKit client.
 */
export const JOINING = 0;
export const JOINED = 1;
export const ACTIVE = 2;

/**
 * Only what this module reads, so a fake in a test is three fields and not a
 * protobuf message. `Room` and `ParticipantInfo` from the SDK satisfy these
 * structurally, which is what keeps the adapter honest.
 */
export type RoomInfo = {
  name: string;
  numParticipants: number;
  numPublishers: number;
  activeRecording: boolean;
  /** Unix seconds. `bigint` on the wire. */
  creationTime: bigint | number;
  maxParticipants: number;
};

export type ParticipantState = { state: number };

export type MediaClient = {
  listRooms(): Promise<RoomInfo[]>;
  listParticipants(room: string): Promise<ParticipantState[]>;
};

export type RoomReading = {
  /** The provider's room name, with our prefix stripped back off. */
  roomId: string;
  participants: number;
  publishers: number;
  maxParticipants: number;
  recording: boolean;
  openedAt: Date | null;
  /**
   * Participants connected but not yet carrying media. Null when this room's
   * participant list was not read because of the probe cap.
   */
  settling: number | null;
};

export type MediaHealth = {
  url: string;
  /** Live rooms first, then idle ones; both capped for display by the caller. */
  rooms: RoomReading[];
  /** Rooms with at least one person in them. */
  liveRooms: number;
  /** Rooms the SFU is still holding open with nobody inside. */
  idleRooms: number;
  participants: number;
  publishers: number;
  /**
   * Rooms the SFU says are recording. §5.7.8 is "nothing is recorded", and the
   * token sets `recorder: false`, so this is an assertion: any value above
   * zero is a finding, not a statistic.
   */
  recordingRooms: number;
  /** Participants connected to the SFU but not yet publishing or subscribing. */
  settling: number;
  /** Live rooms whose participant list was not read. */
  unprobed: number;
  probeCap: number;
};

/**
 * How many live rooms get their participant list read.
 *
 * `listParticipants` is one round trip per room, inside a page render, and the
 * page already does a dozen reads. The rooms are probed busiest-first, so the
 * cap drops the least interesting ones, and `unprobed` says out loud that it
 * happened. Four participants is the room ceiling, so eight rooms is a
 * 32-person upper bound on what the probe describes.
 */
export const PROBE_CAP = 8;

/** Rooms listed in the panel. The counts above are over all of them. */
export const ROOM_DISPLAY_CAP = 12;

function unixToDate(seconds: bigint | number): Date | null {
  const value = typeof seconds === "bigint" ? Number(seconds) : seconds;
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000);
}

/**
 * Read and shape the SFU's current state.
 *
 * Takes the client rather than building one, which is what makes this testable
 * without an account: the fake is an object with two methods.
 */
export async function readMediaHealth(
  client: MediaClient,
  url: string,
  options: { probeCap?: number; displayCap?: number } = {},
): Promise<Loaded<MediaHealth>> {
  const probeCap = options.probeCap ?? PROBE_CAP;
  const displayCap = options.displayCap ?? ROOM_DISPLAY_CAP;

  /**
   * A LiveKit project can be shared with a staging deploy or a spike, and
   * `providerRoomName` prefixes ours precisely so they are distinguishable.
   * Counting somebody else's rooms as live classes would be a health panel
   * reporting on the wrong system.
   */
  const prefix = providerRoomName("");
  const all = await client.listRooms();
  const ours = all.filter((room) => room.name.startsWith(prefix));

  // Busiest first: the cap must drop the quiet rooms, not the full one.
  const ordered = [...ours].sort((a, b) => b.numParticipants - a.numParticipants);
  const live = ordered.filter((room) => room.numParticipants > 0);
  const probed = live.slice(0, probeCap);

  const settlingByRoom = new Map<string, number>();
  await Promise.all(
    probed.map(async (room) => {
      try {
        const people = await client.listParticipants(room.name);
        settlingByRoom.set(
          room.name,
          people.filter((p) => p.state === JOINING || p.state === JOINED).length,
        );
      } catch {
        /**
         * One room that will not answer must not lose the other eleven.
         * The reading stays null, which renders as an em dash — "not read" and
         * "nobody settling" are opposite facts and must not share a cell.
         */
      }
    }),
  );

  const rooms: RoomReading[] = ordered.slice(0, displayCap).map((room) => ({
    roomId: room.name.startsWith(prefix) ? room.name.slice(prefix.length) : room.name,
    participants: room.numParticipants,
    publishers: room.numPublishers,
    maxParticipants: room.maxParticipants,
    recording: room.activeRecording,
    openedAt: unixToDate(room.creationTime),
    settling: settlingByRoom.has(room.name) ? settlingByRoom.get(room.name)! : null,
  }));

  return {
    ok: true,
    url,
    rooms,
    liveRooms: live.length,
    idleRooms: ours.length - live.length,
    participants: ours.reduce((sum, room) => sum + room.numParticipants, 0),
    publishers: ours.reduce((sum, room) => sum + room.numPublishers, 0),
    recordingRooms: ours.filter((room) => room.activeRecording).length,
    settling: [...settlingByRoom.values()].reduce((sum, n) => sum + n, 0),
    unprobed: live.length - settlingByRoom.size,
    probeCap,
  };
}

/* ------------------------------------------------------------ room health */

/** The three words `reportGradeAction` allow-lists. Nothing else reaches the column. */
export const GRADES = ["good", "fair", "poor"] as const;
export type Grade = (typeof GRADES)[number];

/** A week. Long enough that a quiet Tuesday is not read as a healthy platform. */
export const GRADE_WINDOW_HOURS = 24 * 7;

export type GradeHealth = {
  windowHours: number;
  good: number;
  fair: number;
  poor: number;
  /** Joined the room but never reported — an old client, or a hard drop. */
  unreported: number;
  /** Everybody who joined in the window, reported or not. */
  total: number;
  reported: number;
  /** Of the reported ones. Null when nothing was reported — never 0. */
  poorPercent: number | null;
};

export type GradeRow = { connectionGrade: string | null; count: number };

/**
 * Fold the grade counts into one reading.
 *
 * Deliberately returns platform-wide totals and nothing per-person. See the
 * file header: this measures ISPs, and the only safe aggregate is one nobody
 * is named in.
 */
export function shapeGrades(rows: GradeRow[], windowHours = GRADE_WINDOW_HOURS): Loaded<GradeHealth> {
  const tally: Record<Grade, number> = { good: 0, fair: 0, poor: 0 };
  let unreported = 0;

  for (const row of rows) {
    const count = Number.isFinite(row.count) ? Math.max(0, Math.trunc(row.count)) : 0;
    const grade = row.connectionGrade?.trim().toLowerCase();
    if (grade === "good" || grade === "fair" || grade === "poor") {
      tally[grade] += count;
    } else {
      /**
       * Null, blank, or a value the allow-list would not have written. All
       * three mean "no grade on record", and splitting them would invite a
       * reader to treat an unknown string as a fourth quality band.
       */
      unreported += count;
    }
  }

  const reported = tally.good + tally.fair + tally.poor;

  return {
    ok: true,
    windowHours,
    ...tally,
    unreported,
    total: reported + unreported,
    reported,
    // Nothing reported is not "0% poor". It is no data, and it renders as one.
    poorPercent: reported === 0 ? null : Math.round((tally.poor / reported) * 100),
  };
}

/* --------------------------------------------------------- network health */

/** A line losing one packet in twenty stutters on video and clips speech. */
export const LOSSY_PERCENT = 5;

export type NetworkHealth = {
  windowHours: number;
  /** Seats whose browser said which path its media took. */
  pathReported: number;
  relayed: number;
  /** Of `pathReported`. Null when no browser reported a path — never 0. */
  relayedPercent: number | null;
  /** Seats whose browser reported its packet loss. */
  lossReported: number;
  /** Mean loss across those seats, to one decimal. Null when none reported. */
  averageLossPercent: number | null;
  /** Seats that lost `LOSSY_PERCENT` or more. */
  lossy: number;
};

/** Platform-wide only, like the grades: nobody is named in a network figure either. */
export function shapeNetwork(
  paths: Array<{ relayed: boolean | null; count: number }>,
  loss: { reported: number; average: number | null; lossy: number },
  windowHours = GRADE_WINDOW_HOURS,
): Loaded<NetworkHealth> {
  const safe = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0);
  let relayed = 0;
  let direct = 0;
  for (const row of paths) {
    if (row.relayed === true) relayed += safe(row.count);
    else if (row.relayed === false) direct += safe(row.count);
  }
  const pathReported = relayed + direct;
  const lossReported = safe(loss.reported);
  return {
    ok: true,
    windowHours,
    pathReported,
    relayed,
    relayedPercent: pathReported === 0 ? null : Math.round((relayed / pathReported) * 100),
    lossReported,
    averageLossPercent:
      lossReported === 0 || loss.average === null || !Number.isFinite(loss.average)
        ? null
        : Math.round(loss.average * 10) / 10,
    lossy: safe(loss.lossy),
  };
}

/* ------------------------------------------------------------- the loaders */

/**
 * Short on purpose, and the same budget the VPS agent gets.
 *
 * LiveKit Cloud is a third party on the far side of the internet. A hung
 * request must not hold the platform page open, because the page's whole job
 * is to be readable when something is wrong.
 */
export const MEDIA_TIMEOUT_MS = 2500;

function reasonFrom(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // Trimmed: a stack or a wrapped protobuf dump in a UI sentence is noise.
  return message.length > 200 ? `${message.slice(0, 197)}…` : message;
}

export async function loadMediaHealth(): Promise<Maybe<MediaHealth>> {
  await ensureProviderConfig();
  const config = readProviderConfig();
  if (!config) {
    const status = providerStatus();
    return {
      ok: false,
      reason: status.configured
        ? "The media provider's credentials are present but incomplete, so the SFU cannot be read."
        : status.message,
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Lazy, for the reason `provider.ts` gives: a top-level import drags the
    // protobuf runtime into every graph that reaches this file.
    const { RoomServiceClient } = await import("livekit-server-sdk");
    // The REST API is https where clients connect over wss. Same host.
    const client = new RoomServiceClient(
      config.url.replace(/^ws/, "http"),
      config.apiKey,
      config.apiSecret,
    );

    const timeout = new Promise<Degraded>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            ok: false,
            reason: `${config.url} did not answer within ${MEDIA_TIMEOUT_MS}ms. Rooms may still be working — this is the console's read timing out, not a verdict on the SFU.`,
          }),
        MEDIA_TIMEOUT_MS,
      );
    });

    return await Promise.race([readMediaHealth(client, config.url), timeout]);
  } catch (error) {
    return {
      ok: false,
      reason: `The media provider at ${config.url} could not be read: ${reasonFrom(error)}. Live classes may be affected — check the LiveKit project before telling a tutor it is their connection.`,
    };
  } finally {
    // An uncleared timer keeps the node process alive for 2.5s per render.
    if (timer) clearTimeout(timer);
  }
}

export async function loadGradeHealth(now: Date = new Date()): Promise<Maybe<GradeHealth>> {
  const since = new Date(now.getTime() - GRADE_WINDOW_HOURS * 60 * 60 * 1000);

  try {
    const rows = await prisma.studioParticipant.groupBy({
      by: ["connectionGrade"],
      where: {
        joinedAt: { gte: since },
        /**
         * An operations observer's own broadband is not this room's health,
         * and an invisible participant is invisible here too — the one place
         * they are never invisible is the audit log.
         */
        invisible: false,
      },
      _count: { _all: true },
    });

    return shapeGrades(
      rows.map((row) => ({ connectionGrade: row.connectionGrade, count: row._count._all })),
    );
  } catch (error) {
    /**
     * Matched by code — P2021/P2022/42P01/42703 — never by message text, which
     * Prisma rewords between releases. Without this the panel 500s the whole
     * platform console on every database where phase11/001 has not run.
     */
    if (isStudioNotMigrated(error)) {
      return {
        ok: false,
        reason:
          "The Studio tables are not on this database yet, so no room health has been recorded. Apply database/migrations/phase11/001-studio.sql.",
      };
    }
    return { ok: false, reason: `Recorded room health could not be read: ${reasonFrom(error)}` };
  }
}

export async function loadNetworkHealth(now: Date = new Date()): Promise<Maybe<NetworkHealth>> {
  const since = new Date(now.getTime() - GRADE_WINDOW_HOURS * 60 * 60 * 1000);
  const where = { joinedAt: { gte: since }, invisible: false };

  try {
    const [paths, loss, lossy] = await Promise.all([
      prisma.studioParticipant.groupBy({
        by: ["relayed"],
        where: { ...where, relayed: { not: null } },
        _count: { _all: true },
      }),
      prisma.studioParticipant.aggregate({
        where: { ...where, packetLossPercent: { not: null } },
        _avg: { packetLossPercent: true },
        _count: { packetLossPercent: true },
      }),
      prisma.studioParticipant.count({ where: { ...where, packetLossPercent: { gte: LOSSY_PERCENT } } }),
    ]);

    return shapeNetwork(
      paths.map((row) => ({ relayed: row.relayed, count: row._count._all })),
      { reported: loss._count.packetLossPercent, average: loss._avg.packetLossPercent, lossy },
    );
  } catch (error) {
    if (isStudioNotMigrated(error)) {
      return {
        ok: false,
        reason:
          "The network columns are not on this database yet, so relay share and packet loss cannot be shown. Apply database/migrations/phase15/110-f-studio-network-stats.sql.",
      };
    }
    return { ok: false, reason: `Recorded network health could not be read: ${reasonFrom(error)}` };
  }
}

export type StudioHealth = {
  generatedAt: Date;
  media: Maybe<MediaHealth>;
  grades: Maybe<GradeHealth>;
  network: Maybe<NetworkHealth>;
};

/**
 * Both halves, in parallel, neither able to fail the other.
 *
 * `Promise.all` is safe here only because every branch below returns a reason
 * instead of rejecting — which is the property the tests pin.
 */
export async function loadStudioHealth(now: Date = new Date()): Promise<StudioHealth> {
  const [media, grades, network] = await Promise.all([
    loadMediaHealth(),
    loadGradeHealth(now),
    loadNetworkHealth(now),
  ]);
  return { generatedAt: now, media, grades, network };
}
