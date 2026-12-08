/**
 * Pure parsers for the two log formats this box produces: nginx's combined
 * access log and pm2's process logs.
 *
 * One rule governs the whole file: **nothing here throws.** A log is a stream
 * of other people's output - a half-written line from a rotation, a binary
 * blob from a port scanner, a stack trace split across twenty lines. A parser
 * that throws on one bad line loses the whole file, and that is precisely the
 * moment somebody is reading logs. Malformed input returns `null` and is
 * counted; it is never raised.
 *
 * No imports and no I/O: the agent on the VPS, the admin console and the
 * tests all need this, and only one of them has a filesystem.
 */

export type AccessEntry = {
  ip: string;
  time: Date | null;
  method: string | null;
  /** Path with the query string removed - grouping needs the route, not the args. */
  path: string;
  query: string | null;
  protocol: string | null;
  status: number;
  /** Response bytes. nginx writes "-" for none, which reads as 0. */
  bytes: number;
  referer: string | null;
  userAgent: string | null;
  /** Milliseconds, from `rt=` or a trailing float, when the format carries one. */
  requestMs: number | null;
};

/**
 * nginx combined, with an optional trailing extension (CloudPanel appends
 * request and upstream time on some vhosts).
 *
 * The quoted groups allow backslash escapes because nginx escapes a literal
 * quote inside a request line, and a naive `[^"]*` would end the group early
 * and reject the line - which is how a scanner's junk request would take the
 * whole summary down to "malformed".
 */
const ACCESS_RE =
  /^(\S+)\s+(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+"((?:[^"\\]|\\.)*)"\s+(\d{3})\s+(\d+|-)(?:\s+"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)")?(.*)$/;

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

const NGINX_TIME_RE = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:\s+([+-]\d{4}))?$/;

/** `10/Oct/2000:13:55:36 +0530` to a Date, or null when it is not that. */
export function parseNginxTime(raw: string): Date | null {
  if (typeof raw !== "string") return null;
  const match = NGINX_TIME_RE.exec(raw.trim());
  if (!match) return null;
  const month = MONTHS[match[2]!.toLowerCase()];
  if (!month) return null;
  const offset = match[7] ? `${match[7].slice(0, 3)}:${match[7].slice(3)}` : "Z";
  const date = new Date(`${match[3]}-${month}-${match[1]}T${match[4]}:${match[5]}:${match[6]}${offset}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Pull a request duration out of whatever the vhost appended, if anything. */
function parseTrailingMs(tail: string): number | null {
  const tagged = /\b(?:rt|request_time|urt|upstream_response_time)[=:]\s*"?(\d+(?:\.\d+)?)/.exec(tail);
  const raw = tagged ?? /(?:^|\s)(\d+\.\d+)\s*$/.exec(tail);
  if (!raw) return null;
  const seconds = Number(raw[1]);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

function unquoted(value: string | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") return null;
  return trimmed;
}

/**
 * One nginx access line, or null when the line is not one.
 *
 * Null covers every kind of junk a real log holds: a rotation marker, a blank
 * line, a truncated write, a request with no method. The caller counts the
 * nulls rather than assuming a log is well formed.
 */
export function parseNginxAccessLine(line: string): AccessEntry | null {
  if (typeof line !== "string") return null;
  const match = ACCESS_RE.exec(line.trim());
  if (!match) return null;

  const status = Number(match[6]);
  if (!Number.isInteger(status) || status < 100 || status > 599) return null;

  const request = match[5] ?? "";
  const parts = request.split(/\s+/).filter(Boolean);
  // "GET /x HTTP/1.1" is the shape. Anything else is kept raw rather than
  // guessed at - a malformed request line is itself worth seeing.
  const hasShape = parts.length >= 2 && /^[A-Z]{3,10}$/.test(parts[0]!);
  const target = hasShape ? parts[1]! : request;
  const queryAt = target.indexOf("?");

  const bytesRaw = match[7]!;
  return {
    ip: match[1]!,
    time: parseNginxTime(match[4] ?? ""),
    method: hasShape ? parts[0]! : null,
    path: queryAt === -1 ? target : target.slice(0, queryAt),
    query: queryAt === -1 ? null : target.slice(queryAt + 1) || null,
    protocol: hasShape && parts.length > 2 ? parts[2]! : null,
    status,
    bytes: bytesRaw === "-" ? 0 : Number(bytesRaw),
    referer: unquoted(match[8]),
    userAgent: unquoted(match[9]),
    requestMs: parseTrailingMs(match[10] ?? ""),
  };
}

const BOT_RE =
  /bot|crawl|spider|slurp|bingpreview|headlesschrome|python-requests|curl\/|wget|facebookexternalhit|semrush|ahrefs|petalbot/i;

export function isBotAgent(userAgent: string | null): boolean {
  return typeof userAgent === "string" && BOT_RE.test(userAgent);
}

export type StatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "other";

function statusClass(status: number): StatusClass {
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "other";
}

export type AccessProblem = {
  status: number;
  path: string;
  ip: string;
  referer: string | null;
  userAgent: string | null;
  time: Date | null;
};

export type AccessSummary = {
  lines: number;
  parsed: number;
  /** Lines that were not access lines. A non-zero count is information, not noise. */
  malformed: number;
  statusClasses: Record<StatusClass, number>;
  topPaths: Array<{ path: string; hits: number }>;
  slowestPaths: Array<{ path: string; hits: number; worstMs: number; meanMs: number }>;
  botHits: number;
  /** A capped sample of 4xx/5xx, newest first. The caller must say that it is capped. */
  problems: AccessProblem[];
  from: Date | null;
  to: Date | null;
  /** Requests per minute across the window, or null when the window is under a minute. */
  perMinute: number | null;
  /** The cap each list was cut at, so the page can say so instead of implying completeness. */
  caps: { topPaths: number; slowestPaths: number; problems: number };
};

const TOP_N = 10;
const PROBLEM_N = 25;

/**
 * Fold a slice of access log into the numbers the console shows.
 *
 * One pass, bounded memory in the problem list: this runs over the tail of a
 * log, and the tail is all the agent will ever send.
 */
export function summariseAccessLog(lines: readonly string[]): AccessSummary {
  const statusClasses: Record<StatusClass, number> = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 };
  const hits = new Map<string, number>();
  const timing = new Map<string, { hits: number; worstMs: number; totalMs: number; timed: number }>();
  const problems: AccessProblem[] = [];
  let parsed = 0;
  let malformed = 0;
  let botHits = 0;
  let from: Date | null = null;
  let to: Date | null = null;

  for (const line of lines) {
    if (typeof line !== "string" || !line.trim()) continue;
    const entry = parseNginxAccessLine(line);
    if (!entry) {
      malformed += 1;
      continue;
    }
    parsed += 1;
    statusClasses[statusClass(entry.status)] += 1;
    hits.set(entry.path, (hits.get(entry.path) ?? 0) + 1);
    if (isBotAgent(entry.userAgent)) botHits += 1;

    if (entry.requestMs != null) {
      const row = timing.get(entry.path) ?? { hits: 0, worstMs: 0, totalMs: 0, timed: 0 };
      row.hits += 1;
      row.timed += 1;
      row.totalMs += entry.requestMs;
      row.worstMs = Math.max(row.worstMs, entry.requestMs);
      timing.set(entry.path, row);
    }

    if (entry.status >= 400) {
      problems.push({
        status: entry.status,
        path: entry.path,
        ip: entry.ip,
        referer: entry.referer,
        userAgent: entry.userAgent,
        time: entry.time,
      });
      if (problems.length > PROBLEM_N) problems.shift();
    }

    if (entry.time) {
      if (!from || entry.time < from) from = entry.time;
      if (!to || entry.time > to) to = entry.time;
    }
  }

  const spanMinutes = from && to ? (to.getTime() - from.getTime()) / 60000 : 0;

  return {
    lines: lines.length,
    parsed,
    malformed,
    statusClasses,
    topPaths: [...hits.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOP_N)
      .map(([path, count]) => ({ path, hits: count })),
    slowestPaths: [...timing.entries()]
      .map(([path, row]) => ({
        path,
        hits: row.hits,
        worstMs: row.worstMs,
        meanMs: Math.round(row.totalMs / row.timed),
      }))
      .sort((a, b) => b.worstMs - a.worstMs || a.path.localeCompare(b.path))
      .slice(0, TOP_N),
    botHits,
    problems: problems.slice().reverse(),
    from,
    to,
    perMinute: spanMinutes >= 1 ? Math.round((parsed / spanMinutes) * 10) / 10 : null,
    caps: { topPaths: TOP_N, slowestPaths: TOP_N, problems: PROBLEM_N },
  };
}

export type Pm2Level = "error" | "warn" | "info";

export type Pm2Entry = {
  time: Date | null;
  level: Pm2Level;
  /** The pm2 stream name, when the line carries the `0|app |` prefix. */
  process: string | null;
  message: string;
  /** Continuation lines. A stack trace belongs to the entry that threw it. */
  stack: string[];
  /**
   * Where the entry's first line starts: a byte offset into the file when the
   * lines came from `parsePm2Lines`, a line index when they came from text.
   * The app log viewer's permalinks are built on it.
   */
  offset: number;
  /** The stamp exactly as pm2 wrote it, in the server's own clock. */
  stamp: string | null;
};

/** One line of a log file and where it starts. */
export type Pm2Line = { offset: number; text: string };

/** `0|ibgram-n | ` - pm2's combined-stream prefix. Absent in the per-app files. */
const PM2_PREFIX_RE = /^\s*(\d+)\|([^|]{1,40}?)\s*\|\s?/;
/** `pm2 --time` writes a stamp then a colon; a bare log has none. */
const PM2_TIME_RE = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)\s*:?\s/;
/**
 * A continuation rather than a new entry: `at x (y.js:1:1)`, the `... 3 more`
 * tail, a caret column marker, a closing brace from a dumped object, or any
 * line that begins with whitespace.
 */
const PM2_CONTINUATION_RE = /^(?:\s|at\s|Caused by:|\.\.\.\s*\d+\s*more|\^+\s*$|[}\])])/;

function levelOf(message: string, fallback: Pm2Level): Pm2Level {
  if (/(^|\W)(error|fatal|unhandledrejection|uncaughtexception)(\W|$)/i.test(message)) return "error";
  if (/(^|\W)warn(ing)?(\W|$)/i.test(message)) return "warn";
  return fallback;
}

/**
 * pm2 log text to entries, with stack traces attached to the line that threw.
 *
 * `defaultLevel` is the file's own level: everything in `*-error.log` is an
 * error whether or not the word appears in it.
 */
export function parsePm2Log(text: string, defaultLevel: Pm2Level = "info"): Pm2Entry[] {
  if (typeof text !== "string" || !text) return [];
  return parsePm2Lines(
    text.split(/\r?\n/).map((line, index) => ({ offset: index, text: line })),
    defaultLevel,
  );
}

/** The same, over lines that already know where they start in the file. */
export function parsePm2Lines(lines: readonly Pm2Line[], defaultLevel: Pm2Level = "info"): Pm2Entry[] {
  if (!Array.isArray(lines)) return [];
  const entries: Pm2Entry[] = [];

  for (const line of lines) {
    const raw = line?.text;
    if (typeof raw !== "string" || !raw.trim()) continue;

    const prefix = PM2_PREFIX_RE.exec(raw);
    const process = prefix ? prefix[2]!.trim() || null : null;
    const body = prefix ? raw.slice(prefix[0].length) : raw;

    const stamp = PM2_TIME_RE.exec(body);
    const message = stamp ? body.slice(stamp[0].length) : body;

    // A stamp-less line that looks like a trace belongs to the entry above it.
    // With no entry above it, it stands alone rather than being dropped -
    // losing a stack trace because the tail began mid-exception is exactly the
    // failure this parser exists to avoid.
    if (!stamp && PM2_CONTINUATION_RE.test(body) && entries.length > 0) {
      entries[entries.length - 1]!.stack.push(body.replace(/\s+$/, ""));
      continue;
    }

    const time = stamp ? new Date(stamp[1]!.replace(" ", "T").replace(",", ".")) : null;
    entries.push({
      time: time && !Number.isNaN(time.getTime()) ? time : null,
      level: levelOf(message, defaultLevel),
      process,
      message: message.replace(/\s+$/, ""),
      stack: [],
      offset: line.offset,
      stamp: stamp ? stamp[1]! : null,
    });
  }

  return entries;
}
