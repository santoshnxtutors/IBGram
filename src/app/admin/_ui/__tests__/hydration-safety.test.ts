/**
 * Hydration mismatches in the console are invisible to lint, typecheck and
 * build — they only show up as a red overlay in the browser. One shipped:
 * DensityToggle seeded useState from localStorage, so the server rendered
 * "cozy" and the client rendered the stored value and React reported mismatched
 * attributes.
 *
 * These scan every "use client" component in the admin tree for the sources
 * React lists in that error message.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ADMIN = path.join(process.cwd(), "src", "app", "admin");

function tsxFiles(dir: string = ADMIN): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsxFiles(full));
    else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * Comments blanked out, so that documenting a hydration bug does not register
 * as committing one.
 *
 * This matters: the guard flagged ReasonDialog.tsx purely because a comment
 * explaining the DensityToggle mistake contained the word `localStorage`. A
 * guard that punishes writing the lesson down teaches people to delete the
 * comment, which is the opposite of the point. Whitespace is substituted
 * character-for-character so line numbers stay correct.
 */
function stripComments(source: string): string {
  const blank = (match: string) => match.replace(/[^\n]/g, " ");
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (match, prefix: string) => prefix + blank(match.slice(prefix.length)));
}

function clientComponents(): Array<{ file: string; text: string; code: string }> {
  return tsxFiles()
    .filter((file) => !file.includes("__tests__"))
    .map((file) => {
      const text = readFileSync(file, "utf8");
      return { file: path.relative(process.cwd(), file), text, code: stripComments(text) };
    })
    .filter(({ text }) => /^\s*["']use client["']/m.test(text));
}

/** The body of a `function name(...) { ... }` declaration, if the file has one. */
function functionBody(source: string, name: string): string | null {
  const start = source.search(new RegExp(`function\\s+${name}\\s*[(<]`));
  if (start === -1) return null;
  const open = source.indexOf("{", start);
  if (open === -1) return null;
  let depth = 1;
  let i = open + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    i += 1;
  }
  return source.slice(open, i);
}

/**
 * Pull the argument of every `useState(...)` call. Hydration only breaks when
 * the *initial* value differs between server and client, so the initialiser is
 * the only place that matters — an onClick reading localStorage is fine.
 *
 * A bare identifier is resolved to that function's body: the bug that actually
 * shipped was `useState(storedDensity)`, where the client-only access sat one
 * hop away. Scanning only the literal argument would have passed it.
 */
function stateInitialisers(source: string): string[] {
  const found: string[] = [];
  const re = /useState[^(]*\(/g;
  while (re.exec(source) !== null) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")") depth -= 1;
      i += 1;
    }
    const argument = source.slice(re.lastIndex, i - 1).trim();
    found.push(argument);

    const bareIdentifier = /^[A-Za-z_$][\w$]*$/.test(argument);
    if (bareIdentifier) {
      const body = functionBody(source, argument);
      if (body) found.push(body);
    }

    // Every function CALLED from the initialiser, at any depth in the
    // expression. `useState({ password: suggestPassword() })` hid a
    // Math.random() one hop away inside an object literal, which the
    // bare-identifier case above does not reach — so the initial password
    // differed between the server's HTML and the client's first render.
    for (const call of argument.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = call[1]!;
      if (name === "useState" || RESOLVE_SKIP.has(name)) continue;
      const body = functionBody(source, name);
      if (body) found.push(body);
    }
  }
  return found;
}

/**
 * Names not worth resolving: either they are the very APIs being looked for
 * (so the literal match already fires), or they are standard constructs whose
 * bodies are not in this file.
 */
const RESOLVE_SKIP = new Set(["Date", "Set", "Map", "Array", "Object", "String", "Number", "Boolean", "JSON"]);

const CLIENT_ONLY = [
  { name: "localStorage", pattern: /\blocalStorage\b/ },
  { name: "sessionStorage", pattern: /\bsessionStorage\b/ },
  { name: "window.", pattern: /\bwindow\s*\./ },
  { name: "document.", pattern: /\bdocument\s*\./ },
  { name: "navigator.", pattern: /\bnavigator\s*\./ },
  { name: "Date.now()", pattern: /\bDate\.now\s*\(/ },
  { name: "new Date() with no argument", pattern: /\bnew Date\s*\(\s*\)/ },
  { name: "Math.random()", pattern: /\bMath\.random\s*\(/ },
];

describe("hydration safety in admin client components", () => {
  const components = clientComponents();

  it("finds the client components to scan", () => {
    expect(components.length).toBeGreaterThan(3);
  });

  /** The exact bug that shipped. */
  it("never seeds useState from a client-only value", () => {
    const offences: string[] = [];
    for (const { file, code } of components) {
      for (const initialiser of stateInitialisers(code)) {
        for (const { name, pattern } of CLIENT_ONLY) {
          if (pattern.test(initialiser)) {
            offences.push(
              `${file}: useState initialiser reads ${name} — server and client will disagree. ` +
                `Use useSyncExternalStore with a getServerSnapshot instead.`,
            );
          }
        }
      }
    }
    expect(offences).toEqual([]);
  });

  /**
   * A client component that formats "now" during render produces different text
   * on the server than on the client. Server components are fine — they render
   * once — so only "use client" files are scanned.
   */
  it("never formats the current time during a client render", () => {
    const offences: string[] = [];
    for (const { file, text } of components) {
      text.split("\n").forEach((line, index) => {
        if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return;
        // Inside a callback (onClick, setInterval, an effect) this is fine.
        if (/=>|function\s|useEffect|setInterval|setTimeout|addEventListener/.test(line)) return;
        if (/\bnew Date\s*\(\s*\)|\bDate\.now\s*\(/.test(line)) {
          offences.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(offences).toEqual([]);
  });

  it("guards every direct storage access with try/catch", () => {
    // Storage throws outright in a private window with site data blocked.
    const offences: string[] = [];
    for (const { file, code } of components) {
      if (!/\b(?:local|session)Storage\b/.test(code)) continue;
      if (!/\btry\s*\{/.test(code)) offences.push(`${file} touches storage with no try/catch`);
    }
    expect(offences).toEqual([]);
  });
});
