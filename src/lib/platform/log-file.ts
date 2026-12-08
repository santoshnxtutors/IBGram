import "server-only";

import { open, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { LOG_STREAMS, type LogStream } from "./app-log";
import type { Pm2Line } from "./log-parser";

/**
 * Bounded reads of pm2's own log files, from the app process itself.
 *
 * The app runs under pm2 as the same user that owns `~/.pm2/logs`, so it can
 * read the files directly — no agent hop, no shell. Two ceilings keep a 500 MB
 * log from becoming a 500 MB read: a tail never reads more than
 * `TAIL_BYTE_CAP` from the end, and a permalink reads a fixed window around
 * one offset. Nothing here ever reads a whole file.
 */

/** The most one view reads from disk: the tail is "the last 2 MB", and the page says so. */
export const TAIL_BYTE_CAP = 2 * 1024 * 1024;
/** Context read around a permalinked entry. */
export const AROUND_BEFORE_BYTES = 16 * 1024;
export const AROUND_AFTER_BYTES = 48 * 1024;

/** Where pm2 writes, overridable for a box that moved PM2_HOME. Same rule as the VPS agent. */
export function pm2LogDir(): string {
  const explicit = process.env.PLATFORM_PM2_LOG_DIR?.trim();
  if (explicit) return explicit;
  const home = process.env.PM2_HOME?.trim();
  return home ? path.join(home, "logs") : path.join(os.homedir(), ".pm2", "logs");
}

/** The pm2 apps whose logs may be read. Same list, same default as the agent and the platform page. */
export function pm2Apps(): string[] {
  return (process.env.PLATFORM_PM2_APPS ?? "ibgram-nextjs,ibgram-backend")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * The file for one app and stream, or null.
 *
 * `app` must be a configured name and `stream` one of two literals, so nothing
 * a request carries is ever interpolated into a path.
 */
export function pm2LogFile(app: string, stream: LogStream): string | null {
  if (!pm2Apps().includes(app)) return null;
  if (!(LOG_STREAMS as readonly string[]).includes(stream)) return null;
  return path.join(pm2LogDir(), `${app}-${stream}.log`);
}

/**
 * A buffer read from `base` to lines, each with the byte offset it starts at.
 *
 * Offsets are bytes, not characters, because they are what a permalink seeks
 * to. A window that did not start at byte 0 begins mid-line, so its first
 * fragment is dropped; one that stopped short of the end of the file ends
 * mid-line, so its last fragment is dropped too. A final line with no newline
 * at the true end of the file is kept: it is the line being written now.
 */
export function splitLines(buffer: Buffer, base: number, startsMidLine: boolean, endsAtEof: boolean): Pm2Line[] {
  const lines: Pm2Line[] = [];
  let start = 0;

  if (startsMidLine) {
    const first = buffer.indexOf(0x0a);
    if (first === -1) return [];
    start = first + 1;
  }

  while (start < buffer.length) {
    const newline = buffer.indexOf(0x0a, start);
    if (newline === -1) {
      if (endsAtEof) lines.push({ offset: base + start, text: buffer.toString("utf8", start, buffer.length) });
      break;
    }
    const end = newline > start && buffer[newline - 1] === 0x0d ? newline - 1 : newline;
    lines.push({ offset: base + start, text: buffer.toString("utf8", start, end) });
    start = newline + 1;
  }
  return lines;
}

export type LogRead = {
  file: string;
  /** The file's size when it was read. */
  size: number;
  /** Where the read began; above 0 means older lines exist that were not read. */
  start: number;
  lines: Pm2Line[];
};

async function readRange(file: string, start: number, end: number, size: number): Promise<LogRead> {
  const length = Math.max(0, end - start);
  const buffer = Buffer.alloc(length);
  const handle = await open(file, "r");
  try {
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const read = buffer.subarray(0, bytesRead);
    // A file rotated between `stat` and `read` comes back short: whatever was
    // read is still the end of what exists, so it is treated as reaching EOF.
    return { file, size, start, lines: splitLines(read, start, start > 0, end >= size || bytesRead < length) };
  } finally {
    await handle.close();
  }
}

/** The last `TAIL_BYTE_CAP` bytes of a file, as lines. Throws the fs error (ENOENT, EACCES) for the caller to explain. */
export async function readTail(file: string): Promise<LogRead> {
  const info = await stat(file);
  const start = Math.max(0, info.size - TAIL_BYTE_CAP);
  return readRange(file, start, info.size, info.size);
}

/** A window around byte `at`, or null when the file is shorter than that (it rotated). */
export async function readAround(file: string, at: number): Promise<LogRead | null> {
  const info = await stat(file);
  if (!Number.isSafeInteger(at) || at < 0 || at >= info.size) return null;
  const start = Math.max(0, at - AROUND_BEFORE_BYTES);
  const end = Math.min(info.size, at + AROUND_AFTER_BYTES);
  return readRange(file, start, end, info.size);
}
