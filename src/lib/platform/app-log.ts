/**
 * The app log viewer's pure half: what a request may ask for, how a log entry
 * is cleaned before anybody sees it, and how a search is refused before it can
 * lock the server up. No I/O, so the tests need no file and no process.
 *
 * The order everything happens in is the security property, so it is stated
 * once here: entries are **redacted first and searched second**. A search that
 * ran over the raw text would let somebody with `logs.view` confirm a password
 * one guessed character at a time — "does /token=a/ match? /token=ab/?" — from
 * the hit count alone, without the value ever appearing on screen.
 */
import type { Pm2Entry, Pm2Level } from "./log-parser";

export const LOG_STREAMS = ["error", "out"] as const;
export type LogStream = (typeof LOG_STREAMS)[number];

/** Minimum level shown. "warn" means warnings and errors. */
export const LOG_LEVEL_FILTERS = ["all", "warn", "error"] as const;
export type LogLevelFilter = (typeof LOG_LEVEL_FILTERS)[number];

export const SEARCH_MODES = ["text", "regex"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

/** How many entries, counted back from the end of the file, a view looks at. */
export const TAIL_SIZES = [200, 500, 1000, 2000] as const;
export const DEFAULT_TAIL = 500;

/** A search term longer than this is refused rather than run. */
export const SEARCH_MAX_LENGTH = 200;
/** Only this much of each entry is searched, so one pathological line costs a bounded amount. */
export const MATCH_CHAR_CAP = 2000;
/** More repeats than this in one pattern is refused: polynomial backtracking grows with each one. */
export const MAX_QUANTIFIERS = 6;

export type AppLogQuery = {
  app: string;
  stream: LogStream;
  level: LogLevelFilter;
  mode: SearchMode;
  q: string;
  /** "YYYY-MM-DD HH:mm:ss" in the log's own clock, or "" for open-ended. */
  from: string;
  to: string;
  tail: number;
  /** A byte offset: the permalink to one entry. Null for an ordinary tail. */
  at: number | null;
  follow: boolean;
};

/** An entry after redaction — the only shape that ever reaches a page or a download. */
export type AppLogEntry = {
  offset: number;
  stamp: string | null;
  level: Pm2Level;
  process: string | null;
  message: string;
  stack: string[];
};

/* -------------------------------------------------------------------------- */
/* The request                                                                */
/* -------------------------------------------------------------------------- */

function one(params: Record<string, string | string[] | undefined>, key: string): string {
  const value = params[key];
  return (typeof value === "string" ? value : "").trim();
}

/**
 * A "datetime-local" value, or a stamp typed by hand, to the shape pm2 writes.
 *
 * Compared as text rather than as dates, on purpose. pm2's `log_date_format`
 * writes the server's local time with no zone, so turning both sides into Date
 * objects would have to guess a zone for each — and guessing differently for
 * the two is how a filter quietly drops the hour somebody asked about. Text in
 * the log's own clock against text in the log's own clock is exact.
 */
export function normaliseStamp(raw: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw.trim());
  if (!match) return "";
  return `${match[1]} ${match[2]}:${match[3]}:${match[4] ?? "00"}`;
}

/** Narrow whatever the URL carried. Anything unrecognised falls back to a default. */
export function parseAppLogQuery(
  params: Record<string, string | string[] | undefined>,
  apps: readonly string[],
): AppLogQuery {
  const app = one(params, "app");
  const stream = one(params, "stream");
  const level = one(params, "level");
  const mode = one(params, "mode");
  const tail = Number(one(params, "tail"));
  const at = one(params, "at");

  return {
    app: apps.includes(app) ? app : (apps[0] ?? ""),
    stream: (LOG_STREAMS as readonly string[]).includes(stream) ? (stream as LogStream) : "error",
    level: (LOG_LEVEL_FILTERS as readonly string[]).includes(level) ? (level as LogLevelFilter) : "all",
    mode: (SEARCH_MODES as readonly string[]).includes(mode) ? (mode as SearchMode) : "text",
    q: one(params, "q").slice(0, SEARCH_MAX_LENGTH),
    from: normaliseStamp(one(params, "from")),
    to: normaliseStamp(one(params, "to")),
    tail: (TAIL_SIZES as readonly number[]).includes(tail) ? tail : DEFAULT_TAIL,
    at: /^\d{1,15}$/.test(at) ? Number(at) : null,
    follow: one(params, "follow") === "1",
  };
}

/**
 * The query string for a view, defaults left out so a pasted link stays short.
 * `at` and `follow` are deliberately not carried: a permalink is built on
 * purpose with `permalinkHref`, and following is switched on by a link.
 */
export function appLogParams(query: AppLogQuery, change: Partial<AppLogQuery> = {}): URLSearchParams {
  const next = { ...query, ...change };
  const params = new URLSearchParams();
  params.set("app", next.app);
  if (next.stream !== "error") params.set("stream", next.stream);
  if (next.level !== "all") params.set("level", next.level);
  if (next.q) params.set("q", next.q);
  if (next.q && next.mode !== "text") params.set("mode", next.mode);
  if (next.from) params.set("from", next.from);
  if (next.to) params.set("to", next.to);
  if (next.tail !== DEFAULT_TAIL) params.set("tail", String(next.tail));
  if (next.follow) params.set("follow", "1");
  return params;
}

export function appLogHref(query: AppLogQuery, change: Partial<AppLogQuery> = {}): string {
  return `/admin/logs/app/?${appLogParams(query, change).toString()}`;
}

/** A link to one entry: stable until pm2 rotates or truncates the file. */
export function permalinkHref(query: AppLogQuery, offset: number): string {
  const params = new URLSearchParams({ app: query.app, stream: query.stream, at: String(offset) });
  return `/admin/logs/app/?${params.toString()}#L${offset}`;
}

/* -------------------------------------------------------------------------- */
/* Redaction                                                                  */
/* -------------------------------------------------------------------------- */

/** Key names whose value is a credential wherever it appears. Matched as a substring of the lower-cased key. */
const SECRET_KEY_WORDS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "api-key",
  "accesskey",
  "access_key",
  "privatekey",
  "private_key",
  "authorization",
  "cookie",
  "signature",
  "credential",
  "sessionid",
  "session_id",
  "otp",
  "dsn",
];

/**
 * Value-shaped secrets, each bounded so that redacting a hostile line cannot
 * itself become the slow regex this module exists to refuse.
 */
const VALUE_PATTERNS: Array<[RegExp, string]> = [
  // A private key logged as one JSON-escaped line, which is how a mis-pasted
  // service-account file reaches a log.
  [/-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----[\s\S]{0,8000}?-----END [A-Z ]{0,20}PRIVATE KEY-----/g, "[redacted private key]"],
  // postgres://user:password@host, redis://:password@host and friends.
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s:@/]{0,128}):([^\s@/]{1,256})@/gi, "$1$2:[redacted]@"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,4096}/gi, "$1 [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{5,4096}\.[A-Za-z0-9_-]{5,4096}\.[A-Za-z0-9_-]{5,4096}/g, "[redacted jwt]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted aws key]"],
  [/\brzp_(live|test)_[A-Za-z0-9]{6,64}/g, "rzp_$1_[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{16,256}/g, "[redacted api key]"],
];

/** `key=value`, `key: value`, `"key":"value"` — the value is redacted when the key names a secret. */
const KEY_VALUE = /([A-Za-z0-9_.-]{1,64})(["']?\s{0,4}[:=]\s{0,4})("(?:[^"\\]|\\.){0,1024}"|'[^']{0,1024}'|[^\s,;&)}\]"']{1,1024})/g;

const EMAIL = /([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24})\b/g;

/**
 * Strip credentials and mask addresses in one line of log output.
 *
 * Not a guarantee that nothing sensitive survives — a log can hold anything a
 * developer once printed — but every credential shape this codebase is known
 * to handle (session and JWT secrets, Razorpay, AWS, OpenAI-style keys, the
 * agent secret, database URLs) is covered, and addresses are masked the way
 * the rest of the logs console masks them.
 */
export function redactLogText(text: string): string {
  if (typeof text !== "string" || !text) return "";
  let out = text;
  for (const [pattern, replacement] of VALUE_PATTERNS) out = out.replace(pattern, replacement);

  return redactPairs(out, 0).replace(EMAIL, (_match: string, local: string, domain: string) => `${local.slice(0, 1)}***@${domain}`);
}

/**
 * How deep a non-secret value is searched for pairs of its own. A matched
 * value swallows everything inside it, so `request: "GET /reset?token=…"` and
 * `"url":"https://…?token=…"` would otherwise hide the token from the scan.
 * Bounded, so a line of `a=a=a=…` costs a fixed multiple of its length.
 */
const PAIR_DEPTH = 2;

function redactPairs(text: string, depth: number): string {
  // A fresh regex per call: the nested calls run inside the outer replace.
  return text.replace(new RegExp(KEY_VALUE.source, "g"), (match: string, key: string, separator: string, value: string, at: number, whole: string) => {
    const lower = key.toLowerCase();
    if (!SECRET_KEY_WORDS.some((word) => lower.includes(word))) {
      if (depth >= PAIR_DEPTH) return match;
      const quote = value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]) ? value[0] : "";
      const inner = quote ? value.slice(1, -1) : value;
      const cleaned = redactPairs(inner, depth + 1);
      return cleaned === inner ? match : `${key}${separator}${quote}${cleaned}${quote}`;
    }
    // Already redacted by a value pattern above — the value itself, or the
    // token after a scheme word ("Authorization: Bearer [redacted]").
    if (value.includes("[redacted") || whole.startsWith(" [redacted", at + match.length)) return match;
    const quote = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : "";
    return `${key}${separator}${quote}[redacted]${quote}`;
  });
}

export function redactEntry(entry: Pm2Entry): AppLogEntry {
  return {
    offset: entry.offset,
    stamp: entry.stamp,
    level: entry.level,
    process: entry.process,
    message: redactLogText(entry.message),
    stack: entry.stack.map(redactLogText),
  };
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Does a repeated group itself contain a repeat or an alternative?
 *
 * `(a+)+`, `(a*)*`, `(a|aa)+`, `(.*x){20}` — the shapes whose backtracking is
 * exponential. A scan rather than a parser: escapes and character classes are
 * skipped so `[(+]` and `\(` do not read as structure, and anything this misses
 * is still caught by the time limit the matcher runs under. This is the cheap
 * refusal with a sentence attached; the time limit is the guarantee.
 */
export function hasNestedRepeat(pattern: string): boolean {
  const stack: Array<{ risky: boolean }> = [];
  let inClass = false;

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];

    if (char === "\\") {
      index += 1;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "(") {
      stack.push({ risky: false });
      continue;
    }

    const isQuantifier =
      char === "*" || char === "+" || (char === "{" && /^\{\d/.test(pattern.slice(index))) ||
      // `?` straight after `(` is a group modifier, and after another
      // quantifier it is the lazy marker — neither is a repeat of its own.
      (char === "?" && pattern[index - 1] !== "(" && !/[*+?}]/.test(pattern[index - 1] ?? ""));

    if (char === ")") {
      const group = stack.pop();
      const next = pattern[index + 1] ?? "";
      const repeated = next === "*" || next === "+" || next === "?" || (next === "{" && /^\{\d/.test(pattern.slice(index + 1)));
      if (group?.risky && repeated) return true;
      // A repeated group makes its parent risky in turn: ((a+)b)+ is the same shape.
      if (stack.length && (group?.risky || repeated)) stack[stack.length - 1]!.risky = true;
      continue;
    }

    if ((isQuantifier || char === "|") && stack.length) stack[stack.length - 1]!.risky = true;
  }
  return false;
}

function countQuantifiers(pattern: string): number {
  let count = 0;
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "*" || char === "+" || (char === "{" && /^\{\d/.test(pattern.slice(index)))) count += 1;
  }
  return count;
}

/**
 * Why this pattern will not be run, or null when it may be.
 *
 * Every rule carries its own sentence, so the person searching learns how to
 * rewrite the pattern rather than that "search failed".
 */
export function regexRefusal(pattern: string): string | null {
  if (pattern.length > SEARCH_MAX_LENGTH) return `Keep the pattern under ${SEARCH_MAX_LENGTH} characters.`;
  if (/\\[1-9]|\\k</.test(pattern)) {
    return "Back-references (\\1, \\k<name>) are not allowed here: they are what turns a log search into a server that stops answering.";
  }
  if (hasNestedRepeat(pattern)) {
    return "A repeated group that itself repeats or has alternatives — (a+)+, (a|ab)*, (.*x){9} — can take exponential time. Drop the outer repeat.";
  }
  if (countQuantifiers(pattern) > MAX_QUANTIFIERS) {
    return `More than ${MAX_QUANTIFIERS} repeats (*, +, {n}) in one pattern is refused: each one multiplies the work. Search for a fixed piece of the line instead.`;
  }
  try {
    new RegExp(pattern, "i");
  } catch (error) {
    return `That is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`;
  }
  return null;
}

/** What a search is run against: the whole entry, capped. */
export function searchableText(entry: AppLogEntry): string {
  const text = entry.stack.length ? `${entry.message}\n${entry.stack.join("\n")}` : entry.message;
  return text.length > MATCH_CHAR_CAP ? text.slice(0, MATCH_CHAR_CAP) : text;
}

/** Plain-text search: case-insensitive substring, linear, never refused. */
export function textMatches(entries: readonly AppLogEntry[], q: string): AppLogEntry[] {
  const needle = q.toLowerCase();
  return entries.filter((entry) => searchableText(entry).toLowerCase().includes(needle));
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

const LEVEL_RANK: Record<Pm2Level, number> = { info: 0, warn: 1, error: 2 };

export function filterByLevel(entries: readonly AppLogEntry[], level: LogLevelFilter): AppLogEntry[] {
  if (level === "all") return [...entries];
  const floor = level === "error" ? 2 : 1;
  return entries.filter((entry) => LEVEL_RANK[entry.level] >= floor);
}

/**
 * Entries whose stamp falls inside [from, to]. With a bound set, an entry with
 * no stamp is left out: there is no way to know whether it belongs.
 */
export function filterByTime(entries: readonly AppLogEntry[], from: string, to: string): AppLogEntry[] {
  if (!from && !to) return [...entries];
  return entries.filter((entry) => {
    const stamp = entry.stamp ? normaliseStamp(entry.stamp) : "";
    if (!stamp) return false;
    if (from && stamp < from) return false;
    if (to && stamp > to) return false;
    return true;
  });
}

/** The download: entries in file order, as the file wrote them, redacted. */
export function sliceText(entries: readonly AppLogEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const head = [entry.process ? `${entry.process} |` : null, entry.stamp ? `${entry.stamp}:` : null, entry.message]
      .filter(Boolean)
      .join(" ");
    lines.push(head, ...entry.stack);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}
