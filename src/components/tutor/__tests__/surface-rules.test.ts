/**
 * The rules the whole tutor surface is held to — checked against the pages
 * and against the shared panels those pages put on screen.
 *
 * The student surface has had this guard since S0
 * (`src/components/student/__tests__/surface-rules.test.ts`). The tutor
 * surface had none, and that is how `/tutor/reviews` went on importing `Stars`
 * from the retired `dashboard/ui`, and `/tutor/schedule` went on dropping a
 * drop-shadowed `SectionCard` under a house `Section` label, on pages otherwise
 * built entirely on `@/components/tutor`. Nothing anywhere said either was
 * wrong, so nothing ever would have.
 *
 * Same rules as the student copy, with three differences that come from how
 * this surface is built:
 *
 *   1. **It reads the shared panels, not only the routes.** `BookingsPanel`,
 *      `ReviewShare`, `TutorPolicy` and `AccountSettings` live in
 *      `components/dashboard/` and render inside tutor pages. A route file can
 *      be spotless and still put the retired look on screen through one of
 *      them — which is exactly what the two pages above did. The list is read
 *      from the routes' own imports, so a shared panel answers to these rules
 *      from the day a tutor page first imports it. A panel is held to what it
 *      RENDERS rather than banned by name: `TutorPolicy` was rebuilt on the
 *      house set and is welcome here, and banning it by name would only push
 *      the next one to be copied into the route folder instead.
 *   2. **The whole of `dashboard/ui` is retired here, not four names of it.**
 *      All it still holds is `Stars`, kept for the public review form, and
 *      this surface has `Rating` for that; anything else that lands there is
 *      the old look on its way back. The shadcn kit under `@/components/ui/`
 *      is ruled out too: it styles itself with Tailwind's semantic colours,
 *      which no token test can see.
 *   3. **No `dark:`.** `globals.css` declares the tutor surface light-only.
 *      A `dark:` variant is inert today only because a custom variant points
 *      it at a `.dark` class nobody sets; delete that one line and each of
 *      them switches on a second palette that nobody designed or measured
 *      for contrast.
 *
 * Each rule lists every offender at once rather than stopping at the first,
 * because this reads a whole surface and one run should say everything.
 *
 * None of these is a style preference. Each is a defect that has shipped in
 * this repo, and each is invisible to typecheck and to every other test.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.join(__dirname, "..", "..", "..");
const ROOT = path.join(SRC, "app", "(dashboard)", "tutor");

type SourceFile = { name: string; full: string; code: string; raw: string };

const relative = (full: string) => path.relative(SRC, full).replace(/\\/g, "/");

/** Comments stripped, so a file explaining a rule does not break it. */
const strip = (raw: string) => raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function read(full: string): SourceFile {
  const raw = readFileSync(full, "utf8");
  return { name: relative(full), full, code: strip(raw), raw };
}

/** Every .ts/.tsx under the tutor routes, including `_lib`. */
function routes(dir: string, found: SourceFile[] = []): SourceFile[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routes(full, found);
    else if (/\.tsx?$/.test(entry.name)) found.push(read(full));
  }
  return found;
}

/**
 * An `@/` or relative specifier, resolved to a .ts/.tsx file under src/, or
 * null for a package. Anything else (css, json) is not code these rules read —
 * and some of this repo's JSON runs to 25MB.
 */
function resolve(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(SRC, specifier.slice(2))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  const candidates = /\.tsx?$/.test(base)
    ? [base]
    : [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

const ROUTES = routes(ROOT);

/** The `components/dashboard/` modules a tutor route imports, minus `ui`, which rule 2 forbids outright. */
const SHARED = [
  ...new Set(
    ROUTES.flatMap((file) =>
      [...file.code.matchAll(/["']@\/components\/dashboard\/([^"']+)["']/g)].map((match) => match[1]),
    ),
  ),
]
  .filter((name) => name !== "ui")
  .map((name) => {
    const full = resolve(ROOT, `@/components/dashboard/${name}`);
    // Thrown, not skipped: a panel this cannot find is a panel no rule reads.
    if (!full) throw new Error(`a tutor route imports @/components/dashboard/${name} and it could not be resolved`);
    return read(full);
  });

const FILES = [...ROUTES, ...SHARED];

const PROFILE = "app/(dashboard)/tutor/profile/page.tsx";

/**
 * Where a rule is knowingly broken today, and why.
 *
 * Exceptions rather than files left out of the scan: a rule that starts red
 * gets skipped, not fixed (the reasoning `dashboard/__tests__/dead-exports`
 * gives), and a skipped file is checked for nothing — each file here is still
 * held to every OTHER rule. And each exception must still match something: one
 * that outlives its offence goes on to excuse the next file to commit it.
 */
const KNOWN: Record<"hex" | "retired" | "shadcn" | "dark", Record<string, string>> = {
  hex: {
    "app/(dashboard)/tutor/plan/PlanDesk.tsx: #f7941d":
      "Razorpay's checkout modal takes its theme colour as a hex string and cannot read a CSS variable.",
  },
  retired: {},
  shadcn: {
    [PROFILE]: "SearchSelect is the kit's, shared with the marketing payment forms and the console, so it is not the profile's to fork.",
    // The same picker, for the same reason: every long list is searchable (owner, 12 Dec 2026).
    "app/(dashboard)/tutor/schedule/ScheduleClass.tsx": "SearchSelect, the shared searchable picker, for the student list.",
    "app/(dashboard)/tutor/notes/ParentReport.tsx": "SearchSelect, the shared searchable picker, for the student list.",
    "components/dashboard/TimeZoneSetting.tsx": "SearchSelect, the shared searchable picker, for the ~420 time zones.",
  },
  dark: {},
};

function holds(rule: keyof typeof KNOWN, found: string[], message: string) {
  const known = KNOWN[rule];
  expect(found.filter((hit) => !(hit in known)), message).toEqual([]);
  expect(
    Object.keys(known).filter((hit) => !found.includes(hit)),
    `These "${rule}" exceptions no longer match anything. Delete them from KNOWN — the offence is gone, ` +
      `and a stale exception excuses whatever lands in that file next.`,
  ).toEqual([]);
}

const offenders = (test: (file: SourceFile) => boolean) => FILES.filter(test).map((file) => file.name);

const isClient = (file: SourceFile) => /^\s*["']use client["']/.test(file.code);

/**
 * Not followed: `import type`, and an import whose every name is an inline
 * `type` — both are erased at compile time. Nor anything a `"use server"`
 * module imports: a client component calling a server action is the design,
 * and Next swaps that module for a reference before the client bundle sees it.
 */
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:([^;'"]*?)\s+from\s*)?["']([^"']+)["']/gm;
const erased = (clause: string | undefined) => {
  const names = /^\{([^}]*)\}$/
    .exec(clause?.trim() ?? "")?.[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return !!names?.length && names.every((name) => name.startsWith("type "));
};

const graph = new Map<string, { serverOnly: boolean; next: string[] }>();
function node(full: string) {
  let entry = graph.get(full);
  if (!entry) {
    const code = strip(readFileSync(full, "utf8"));
    const specifiers = /^\s*["']use server["']/.test(code)
      ? []
      : [...code.matchAll(IMPORT)].filter((match) => !erased(match[1])).map((match) => match[2]);
    entry = {
      serverOnly: specifiers.includes("server-only"),
      next: specifiers.map((specifier) => resolve(full, specifier)).filter((next): next is string => next !== null),
    };
    graph.set(full, entry);
  }
  return entry;
}

/** The import chain from `start` down to `server-only`, or null. A fresh `seen` per start, so a cycle cannot cache a wrong "clean". */
function trail(start: string): string[] | null {
  const seen = new Set<string>();
  const walk = (full: string): string[] | null => {
    if (seen.has(full)) return null;
    seen.add(full);
    const { serverOnly, next } = node(full);
    if (serverOnly) return [relative(full), "server-only"];
    for (const child of next) {
      const below = walk(child);
      if (below) return [relative(full), ...below];
    }
    return null;
  };
  return walk(start);
}

describe("the tutor surface", () => {
  it("is actually being read", () => {
    // A path typo would make every assertion below pass over an empty list,
    // which is the quietest way for a test like this to stop testing.
    expect(ROUTES.length, "no tutor route files were found — has the path moved?").toBeGreaterThan(5);
    // The same failure for the server-only rule, from either end: it must
    // recognise client files, and its walker must find server-only from the
    // server pages that genuinely reach it — or it clears every client file
    // by never looking.
    expect(FILES.filter(isClient).length, "no \"use client\" file recognised — has the directive check broken?").toBeGreaterThan(5);
    expect(
      ROUTES.some((file) => !isClient(file) && trail(file.full)),
      "the import walker found server-only from no tutor server page — it has stopped following imports",
    ).toBe(true);
  });

  it("never uses a fill-only token as a text colour", () => {
    const FILL_ONLY = ["--ac-orange-500", "--ac-green-600", "--ac-azure-500", "--ac-spine-attention"];
    const asText = new RegExp(
      `(\\bcolor\\s*:\\s*["'\`]?var\\((${FILL_ONLY.join("|")})\\)|text-\\[var\\((${FILL_ONLY.join("|")})\\)\\])`,
    );

    expect(
      offenders((file) => asText.test(file.code)),
      `These use a FILL token as text, which fails WCAG AA at body size. ` +
        `Use --ac-warn for orange text and --ac-ok for green.`,
    ).toEqual([]);
  });

  it("never hardcodes a colour", () => {
    /**
     * `#fff` and `#000` on a navy or danger FILL are the only literals that
     * survive anywhere in this system, and even those are spelled
     * `--ac-ink-on-fill` wherever they can be. Anything else is drift.
     */
    const ALLOWED = new Set(["#fff", "#ffffff", "#000", "#000000"]);
    const found = FILES.flatMap((file) =>
      [...file.code.matchAll(/#[0-9a-fA-F]{3,8}\b/g)]
        .filter((match) => !ALLOWED.has(match[0].toLowerCase()))
        .map((match) => `${file.name}: ${match[0]}`),
    );

    holds("hex", found, "These hardcode a colour. Use a token — the contrast tests cannot see a colour that is not one.");
  });

  it("does not import the retired look back in", () => {
    holds(
      "retired",
      offenders((file) => /["']@\/components\/dashboard\/ui["']/.test(file.code)),
      `These import from the retired dashboard/ui, which keeps Stars only for the public review form. ` +
        `Use Rating from @/components/tutor — and PageTitle, Section, Panel, EmptyInvite and StatusDot for ` +
        `the rest of the old look.`,
    );
  });

  it("does not build with the shadcn kit", () => {
    holds(
      "shadcn",
      offenders((file) => /["']@\/components\/ui\//.test(file.code)),
      `These import from @/components/ui/, the marketing site's kit, which styles itself with Tailwind's ` +
        `semantic colours rather than the --ac tokens. Spread tutorButton() onto a plain button or link, and ` +
        `give a field the --ac-line-strong border the other tutor forms use.`,
    );
  });

  it("never writes a dark: variant", () => {
    holds(
      "dark",
      offenders((file) => /(?<![\w-])dark:(?=[a-z])/.test(file.code)),
      `These write a dark: variant. The tutor surface is light-only (globals.css), and a dark: utility ` +
        `is inert only until the custom variant that disarms it is removed.`,
    );
  });

  it("never value-imports a server-only module into a client component, even through another file", () => {
    /**
     * The failure is total and the message is misleading: a value import of
     * anything that carries `server-only` 500s every route in the group, and
     * the stack points at the import rather than at the page that did it.
     *
     * Walked, not listed. The student copy names its loaders one by one,
     * which goes stale the day a loader is added — and the import that bites
     * on this surface is never the direct one: `t4-islands.tsx` records that
     * `t4-data.ts` reaches `server-only` only through Prisma. So every value
     * import is followed to the bottom (what is not followed is at `IMPORT`).
     */
    const found = FILES.filter(isClient)
      .map((file) => trail(file.full)?.join(" -> "))
      .filter(Boolean);

    expect(
      found,
      `These are "use client" and value-import their way to server-only, which 500s every page in the ` +
        `(dashboard) group. Use \`import type\`, or move the read to a server component.`,
    ).toEqual([]);
  });

  it("never writes a Tailwind class with a placeholder inside the brackets", () => {
    /**
     * This one broke the whole app, from a COMMENT.
     *
     * Tailwind v4 scans the raw file — comments included — for candidate
     * class names. A doc comment explaining a choice wrote an example class
     * with an ellipsis standing in for the real token, Tailwind emitted it as
     * a rule whose value was an ellipsis, the PostCSS parse of `globals.css`
     * failed, and EVERY route returned 500.
     *
     * Checked against the RAW text, not the comment-stripped version, which is
     * the whole point: the scanner does not strip comments either. Only a
     * Tailwind-shaped candidate counts — a utility right before the bracket —
     * so prose may say "…" freely.
     */
    // \u2026 rather than the character itself, so this file is not a candidate either.
    const PLACEHOLDER = /[a-z-]{2,}\[[^\]]*(?:\u2026|\.\.\.)[^\]]*\]/;
    const found = FILES.flatMap((file) => {
      const hit = PLACEHOLDER.exec(file.raw);
      return hit ? [`${file.name}: ${hit[0]}`] : [];
    });

    expect(
      found,
      `Tailwind scans comments and will emit these as real CSS with an ellipsis for a value, which fails ` +
        `the PostCSS parse and 500s every page. Write the example without brackets.`,
    ).toEqual([]);
  });

  it("gives every flex child a chance to shrink", () => {
    /**
     * A flex child without `min-w-0` refuses to shrink below its content, so
     * one long string — a student's name, a Meet URL, a review link — pushes
     * the row past a 360px window and the page slides sideways under a thumb.
     *
     * Loose on purpose, as in the student copy: a file using `flex-1` must use
     * `min-w-0` SOMEWHERE. Strict pairing would fail on every correct case
     * where the child is a fixed-width icon.
     */
    expect(
      offenders((file) => /\bflex-1\b/.test(file.code) && !/\bmin-w-0\b/.test(file.code)),
      "These use flex-1 with no min-w-0 anywhere. At 360px a long name or link will push the row past the viewport.",
    ).toEqual([]);
  });
});
