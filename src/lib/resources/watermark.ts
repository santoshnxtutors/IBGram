/**
 * The identity watermark on every paid Resources screen, after the NXTutors
 * staff-screen watermark: a faint diagonal line with the student's name,
 * their IBGram code and the date, so a photo or screenshot of a page names
 * who it came from. Sparse on purpose (one line per large tile, about 6%
 * ink): you notice it when you look for it, like the print on a banknote, and
 * not while you work. Under each line runs one row of microprint.
 *
 * No logo or title band at the top of the page: the identity is the mark.
 *
 * Pure: the server builds the tile, the browser only paints it.
 */

/** No 0/O, 1/I/L: a code read off a photo must not be ambiguous. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/**
 * The student's IBGram code, "IBG-7K2QF9": the same for the same account on
 * every page and every day, derived from the account id (there is no student
 * number field). Support finds the account by recomputing it over users.
 */
export function studentCode(userId: string): string {
  // Two independent 32-bit FNV-1a passes, three letters from each (31³ each).
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (const ch of String(userId)) {
    const c = ch.codePointAt(0) ?? 0;
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  let out = "";
  for (const seed of [a >>> 0, b >>> 0]) {
    let n = seed % (31 * 31 * 31);
    for (let i = 0; i < 3; i += 1) {
      out += ALPHABET[n % 31];
      n = Math.floor(n / 31);
    }
  }
  return `IBG-${out}`;
}

/** "17 Dec 2026", in the student's day as the server sees it. */
export function watermarkDate(at: Date = new Date()): string {
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c] ?? c);

/**
 * `org`: the tutor or school whose licence gave this login its seat (the
 * licence name, "Greenfield School, Grade 10"), so a photo names the school
 * as well as the learner. Left out for a student's own purchase.
 */
export type TileInput = { name: string; code: string; date: string; org?: string | null; dark?: boolean };

export const TILE = { width: 640, height: 400 } as const;

/**
 * One tile as an SVG data URI for `background-image`. A 640 × 400 tile holds
 * one identity line, so a 1440-wide screen shows about six, and any crop the
 * size of a question still holds one.
 */
export function watermarkTile({ name, code, date, org, dark = false }: TileInput): string {
  const fill = dark ? "#ffffff" : "#0f172a";
  const halo = dark ? "#000000" : "#ffffff";
  const line = esc(`${name.trim().slice(0, 40) || "IBGram student"} · ${code} · ${date}`);
  const micro = esc(`IBGRAM ${code} `.repeat(6).trim());
  const school = org?.trim() ? esc(`via ${org.trim().slice(0, 50)}`) : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE.width}" height="${TILE.height}">` +
    `<g transform="rotate(-24 320 200)" font-family="Inter,Arial,sans-serif" text-anchor="middle">` +
    `<text x="320" y="200" font-size="15" font-weight="600" letter-spacing=".4" fill="${fill}" stroke="${halo}" stroke-width=".6" paint-order="stroke">${line}</text>` +
    `<text x="320" y="212" font-size="4.6" letter-spacing="1.1" font-family="ui-monospace,Menlo,monospace" fill="${fill}">${micro}</text>` +
    (school
      ? `<text x="320" y="229" font-size="12" font-weight="600" letter-spacing=".3" fill="${fill}" stroke="${halo}" stroke-width=".5" paint-order="stroke">${school}</text>`
      : "") +
    `</g></svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}
