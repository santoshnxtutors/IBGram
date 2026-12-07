/**
 * The console paints colour mostly through `style={{ color: "var(--ac-…)" }}`,
 * not Tailwind classes — so `no-invisible-text.test.ts`, which only reads class
 * strings, was blind to the house style. Its own comment conceded that a
 * `style={{}}` object is "checked by eye", and eye-checking is what failed.
 *
 * This resolves every --ac-* token to its hex and measures real contrast for
 * each inline background/colour pair it finds.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ADMIN = path.join(process.cwd(), "src", "app", "admin");
const CSS = readFileSync(path.join(ADMIN, "_ui", "tokens.css"), "utf8");

/**
 * One palette at a time.
 *
 * `tokens.css` holds two: the console's light palette, and
 * `[data-studio-theme="dark"]` for the classroom. They use the same token
 * NAMES by design, so every component works in both without a conditional —
 * and so a whole-file scrape keeps whichever value came last.
 *
 * It did. This suite was reporting 14 failures of the shape "#3b74d4 on
 * #161b22 = 3.82:1" against admin console files: the DARK navy on the DARK
 * surface, for pages that only ever render light. Not one of those pairs
 * exists on a screen, and meanwhile any real light-palette fault was hidden
 * behind the noise.
 *
 * Matched at the start of a line — the comment above the block names the
 * selector as well, and `indexOf` would cut there instead.
 */
const DARK_AT = CSS.search(/^\[data-studio-theme="dark"\]/m);
const LIGHT_CSS = CSS.slice(0, DARK_AT < 0 ? CSS.length : DARK_AT);
const DARK_CSS = DARK_AT < 0 ? "" : CSS.slice(DARK_AT);

/** Every hex token in a slice of tokens.css — not just the --ac-* prefix. */
function tokenMap(css: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of css.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    map[m[1]!] = m[2]!.toLowerCase();
  }
  return map;
}

const LIGHT = tokenMap(LIGHT_CSS);

/**
 * The dark room inherits every name it does not redefine. That is the cascade,
 * not a convenience: the Studio block overrides 20-odd tokens and leaves the
 * rest to `:root`, so spreading light underneath is what the browser does.
 */
const DARK = { ...LIGHT, ...tokenMap(DARK_CSS) };

function resolve(value: string, tokens: Record<string, string>, seen = new Set<string>()): string | null {
  const raw = value.trim();
  const hex = raw.match(/^#[0-9a-fA-F]{6}$/);
  if (hex) return raw.toLowerCase();
  const varMatch = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  if (!varMatch) return null;
  const name = varMatch[1]!;
  if (seen.has(name)) return null;
  seen.add(name);
  const next = tokens[name];
  if (!next) return null;
  return resolve(next, tokens, seen);
}

function srgb(c: number) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string) {
  const v = hex.replace("#", "");
  return (
    0.2126 * srgb(parseInt(v.slice(0, 2), 16)) +
    0.7152 * srgb(parseInt(v.slice(2, 4), 16)) +
    0.0722 * srgb(parseInt(v.slice(4, 6), 16))
  );
}
function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  const [hi, lo] = x > y ? [x, y] : [y, x];
  return (hi + 0.05) / (lo + 0.05);
}

function files(dir = ADMIN): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else if ((entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) && !full.includes("__tests__")) out.push(full);
  }
  return out;
}

/** Pull `style={{ ... }}` objects and read their background/color pairs. */
function inlinePairs(source: string, file: string) {
  const found: Array<{ file: string; line: number; fg: string; bg: string; raw: string }> = [];
  const lines = source.split("\n");

  for (const match of source.matchAll(/style=\{\{([^}]*)\}\}/g)) {
    const body = match[1]!;
    const bg = body.match(/\b(?:background|backgroundColor)\s*:\s*"([^"]+)"/);
    const fg = body.match(/\bcolor\s*:\s*"([^"]+)"/);
    if (!bg || !fg) continue;

    // LIGHT, which the test below proves is the only palette these files render in.
    const fgHex = resolve(fg[1]!, LIGHT);
    const bgHex = resolve(bg[1]!, LIGHT);
    if (!fgHex || !bgHex) continue;

    const line = source.slice(0, match.index).split("\n").length;
    found.push({ file, line, fg: fgHex, bg: bgHex, raw: lines[line - 1]?.trim().slice(0, 90) ?? "" });
  }
  return found;
}

describe("inline-style colour pairs", () => {
  const pairs = files().flatMap((file) =>
    inlinePairs(readFileSync(file, "utf8"), path.relative(process.cwd(), file)),
  );

  it("finds inline colour pairs to check", () => {
    // If this drops to zero the scan has gone blind and the suite below is
    // meaningless — the console is written in this style.
    expect(pairs.length).toBeGreaterThan(5);
  });

  it("knows where the dark palette starts, so the light slice is a real slice", () => {
    expect(DARK_AT, "[data-studio-theme=\"dark\"] not found at the start of a line").toBeGreaterThan(0);
    // The slice must actually have dropped something, or it is the whole file.
    expect(Object.keys(tokenMap(DARK_CSS)).length).toBeGreaterThan(10);
  });

  it("is right to measure the light palette: the console never enters the dark room", () => {
    /**
     * The assumption above, checked instead of asserted in a comment.
     *
     * `data-studio-theme` is set in exactly one component, the classroom, and
     * nothing under src/app/admin sets it. The moment a console surface does,
     * its inline pairs have to be measured against DARK as well — and this
     * test is what will say so, rather than the pairs quietly being wrong.
     */
    const opted = files().filter((file) => readFileSync(file, "utf8").includes("data-studio-theme"));
    expect(opted.map((file) => path.relative(process.cwd(), file))).toEqual([]);
  });

  it("never pairs a foreground and background that are invisible together", () => {
    const bad = pairs
      .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
      .filter((p) => p.ratio < 3)
      .map((p) => `${p.file}:${p.line} ${p.fg} on ${p.bg} = ${p.ratio.toFixed(2)}:1 — ${p.raw}`);
    expect(bad).toEqual([]);
  });

  it("meets AA for every inline text pair", () => {
    const weak = pairs
      .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
      .filter((p) => p.ratio < 4.5)
      .map((p) => `${p.file}:${p.line} ${p.fg} on ${p.bg} = ${p.ratio.toFixed(2)}:1 — ${p.raw}`);
    expect(weak).toEqual([]);
  });
});

describe("the shadcn bridge tokens are checked too", () => {
  // tokens.test.ts scrapes only `--ac-*`, so it saw 28 of the 47 hex tokens in
  // the file it reads. These 19 are live via text-muted-foreground, bg-primary
  // and friends in the admin tree.
  //
  // They are declared on `:root:has(.admin-ui)` rather than `:root`, which is
  // why the light slice is "everything before the dark block" and not "the
  // first :root block" — the narrower cut would have left all of these
  // undefined and this whole describe would have failed on `missing from
  // tokens.css` instead.
  const BRIDGE: Array<[string, string]> = [
    ["--foreground", "--background"],
    ["--card-foreground", "--card"],
    ["--popover-foreground", "--popover"],
    ["--primary-foreground", "--primary"],
    ["--secondary-foreground", "--secondary"],
    ["--muted-foreground", "--muted"],
    ["--accent-foreground", "--accent"],
    ["--destructive-foreground", "--destructive"],
  ];

  it.each(BRIDGE)("%s reads on %s", (fg, bg) => {
    const fgHex = LIGHT[fg];
    const bgHex = LIGHT[bg];
    expect(fgHex, `${fg} missing from tokens.css`).toBeDefined();
    expect(bgHex, `${bg} missing from tokens.css`).toBeDefined();
    const ratio = contrast(fgHex!, bgHex!);
    expect(ratio, `${fg} on ${bg} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps --ac-ink-on-fill readable on every solid fill that uses it", () => {
    const onFill = LIGHT["--ac-ink-on-fill"];
    expect(onFill).toBeDefined();
    for (const fill of ["--ac-navy-500", "--ac-navy-700", "--ac-navy-900", "--ac-danger"]) {
      const ratio = contrast(onFill!, LIGHT[fill]!);
      expect(ratio, `--ac-ink-on-fill on ${fill} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every ink readable on the row-hover wash", () => {
    // tokens.css sets .ac-ledger tbody tr:hover td { background: --ac-azure-50 },
    // so every ink sits on it — a surface the original matrix never included.
    for (const ink of ["--ac-ink", "--ac-ink-2", "--ac-ink-3"]) {
      const ratio = contrast(LIGHT[ink]!, LIGHT["--ac-azure-50"]!);
      expect(ratio, `${ink} on --ac-azure-50 is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });
});


/**
 * The dark room, measured against itself.
 *
 * Scoping the suite above to the light palette would otherwise leave the
 * Studio's palette the only unverified colour in the product — and it is the
 * one surface a tutor stares at for twenty hours a week.
 *
 * tokens.css states its own figures in a comment ("--ac-ink is 15.8:1 on
 * --ac-surface here, --ac-ink-2 is 8.4:1 and --ac-ink-3 is 5.6:1"). A comment
 * is not a check, so these are the check.
 */
describe("the Studio's dark palette", () => {
  it("holds AA for the ink ladder on both dark grounds", () => {
    for (const ground of ["--ac-surface", "--ac-canvas", "--ac-surface-2"]) {
      for (const ink of ["--ac-ink", "--ac-ink-2", "--ac-ink-3"]) {
        const ratio = contrast(DARK[ink]!, DARK[ground]!);
        expect(ratio, `${ink} on ${ground} is ${ratio.toFixed(2)}:1 in the dark room`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("lifts the status hues instead of reusing the light ones", () => {
    /**
     * The light palette's --ac-warn (#9c5513) and --ac-ok (#13733a) are walked
     * DOWN for a white ground; reused on #0d1117 they are barely visible. The
     * block says it lifts them — this is what proves it did.
     */
    for (const hue of ["--ac-warn", "--ac-ok", "--ac-danger"]) {
      const light = LIGHT[hue];
      const dark = DARK[hue];
      expect(dark, `${hue} missing from the dark block`).toBeDefined();
      expect(dark, `${hue} is not lifted for the dark room`).not.toBe(light);
      const ratio = contrast(dark!, DARK["--ac-surface"]!);
      expect(ratio, `${hue} on the dark surface is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps a fill's own text readable on it", () => {
    // --ac-navy-500 is the one brand fill the classroom paints solid.
    const ratio = contrast(DARK["--ac-ink-on-fill"]!, DARK["--ac-navy-500"]!);
    expect(ratio, `--ac-ink-on-fill on --ac-navy-500 is ${ratio.toFixed(2)}:1 in the dark room`).toBeGreaterThanOrEqual(3);
  });
});
