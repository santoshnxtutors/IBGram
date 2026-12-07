/**
 * Where the Search Console service account comes from.
 *
 * ## Why this file exists at all
 *
 * `Iamuseragent.json` sits in the repo root and twenty-two scripts read it
 * with `path.join(process.cwd(), "Iamuseragent.json")`. The plan (Phase 10,
 * "Integrations hub") moves it into the encrypted `Integration` store, which
 * the Phase 10 lane is building right now.
 *
 * So this is an adapter and nothing more. Everything server-side asks
 * `loadServiceAccount()` and never touches a file path, which makes the
 * cutover a single edit inside `readRawCredential` — add a first branch that
 * reads `Integration` where key = "google-search-console", keep the rest as
 * the fallback for local development. No second credential store is built
 * here, deliberately.
 */

export type ServiceAccount = {
  client_email: string;
  private_key: string;
};

export type CredentialSource = "env" | "file" | "integration";

export type LoadedCredential = {
  account: ServiceAccount;
  source: CredentialSource;
  /**
   * The property this credential was stored against, when it came from the
   * `Integration` row. Absent for `env` and `file`, which have no paired
   * config — those fall back to `GSC_SITE_URL`.
   */
  siteUrl?: string;
};

/**
 * Accepts the raw JSON or a base64 blob of it, because a private key pasted
 * into an environment variable loses its newlines often enough that base64 is
 * the form most deploys end up using. `\n` escapes are repaired for the same
 * reason — a PEM with literal backslash-n fails signing with an error that
 * names the algorithm, not the key.
 */
export function parseServiceAccount(raw: string | undefined | null): ServiceAccount | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  let text = trimmed;
  if (!text.startsWith("{")) {
    try {
      text = Buffer.from(text, "base64").toString("utf8").trim();
    } catch {
      return null;
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const email = (parsed as { client_email?: unknown }).client_email;
  const key = (parsed as { private_key?: unknown }).private_key;
  if (typeof email !== "string" || !email.includes("@")) return null;
  if (typeof key !== "string" || !key.includes("PRIVATE KEY")) return null;

  return { client_email: email, private_key: key.replace(/\\n/g, "\n") };
}

/** The repo-root key file, read lazily so a browser bundle never sees `fs`. */
async function readKeyFile(): Promise<string | null> {
  try {
    const [{ readFile }, path] = await Promise.all([
      import("node:fs/promises"),
      import("node:path"),
    ]);
    const file = process.env.GSC_SERVICE_ACCOUNT_FILE?.trim()
      ? process.env.GSC_SERVICE_ACCOUNT_FILE.trim()
      : path.default.join(process.cwd(), "Iamuseragent.json");
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * The one place the credential is resolved.
 *
 * Returns null rather than throwing: "there is no key" is a thing every board
 * has to render as a sentence, not a 500.
 */
export async function loadServiceAccount(): Promise<LoadedCredential | null> {
  /**
   * The Phase 10 cutover, in the order the plan asks for.
   *
   * The encrypted `Integration` row wins, so rotating the key in the console
   * actually changes what the server signs with — which was the whole point of
   * the hub and was not true until this branch existed. `.env` is next, for a
   * deploy that sets the variable directly. The repo-root file is last and is
   * now only a local-development fallback.
   *
   * `loadIntegration` is imported lazily. `src/lib/integrations/store.ts`
   * pulls in Prisma, and this module is reached from `scripts/gsc/*` and from
   * route code that renders before a database is necessarily available; a
   * top-level import would make every one of those pay for the client and
   * would couple the SEO boards to the Integration table existing. The import
   * is cached after the first call, so the cost is once per process.
   *
   * It is also wrapped: `loadIntegration` fails closed on a missing table or a
   * missing key, but a genuinely broken database connection throws, and the
   * credential loader's contract is that "there is no key" is a sentence a
   * board renders rather than a 500.
   */
  try {
    const { loadIntegration } = await import("@/lib/integrations/store");
    const stored = await loadIntegration("gsc");
    const fromStore = parseServiceAccount(stored?.secrets.serviceAccountJson);
    if (fromStore) {
      // The console's "Property" field travels with the key it belongs to. A
      // stored credential for one property combined with an env var naming a
      // different one queries a site the service account may not own, and the
      // API answers 403 — which reads as "the key is wrong" when the key is
      // fine. Blank falls through to `siteProperty()`.
      const siteUrl = stored?.config.siteUrl?.trim();
      return { account: fromStore, source: "integration", ...(siteUrl ? { siteUrl } : {}) };
    }
  } catch {
    // Fall through to the environment. Deliberately silent: this path runs on
    // every GSC board, and a log line per render would bury the one that matters.
  }

  const fromEnv = parseServiceAccount(process.env.GSC_SERVICE_ACCOUNT_JSON);
  if (fromEnv) return { account: fromEnv, source: "env" };

  const fromFile = parseServiceAccount(await readKeyFile());
  if (fromFile) return { account: fromFile, source: "file" };

  return null;
}

/**
 * The property to query, preferring whatever came with the credential.
 *
 * Async because the stored config is, and separate from `siteProperty()`
 * because 22 scripts call that one synchronously and do not have a database.
 */
export async function resolveSiteProperty(): Promise<string> {
  const credential = await loadServiceAccount();
  return credential?.siteUrl?.trim() || siteProperty();
}

/** The property every call is made against, from the environment alone. */
export function siteProperty(): string {
  return process.env.GSC_SITE_URL?.trim() || "sc-domain:ibgram.com";
}

/** Public origin, used to turn an API page URL into a site path. */
export function siteOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://www.ibgram.com").replace(/\/+$/, "");
}

/** "https://www.ibgram.com/uae/" → "/uae/". Anything else is left alone. */
export function toSitePath(url: string): string {
  const origin = siteOrigin();
  if (url.startsWith(origin)) return url.slice(origin.length) || "/";
  // The property is a domain property, so rows arrive for both hosts.
  return url.replace(/^https?:\/\/[^/]+/, "") || url;
}
