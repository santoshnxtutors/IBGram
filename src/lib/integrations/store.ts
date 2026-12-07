/**
 * Reading a stored credential from outside the admin console.
 *
 * ## Why this file exists
 *
 * Phase 10's done-when is "every credential is encrypted in `Integration`".
 * The hub that writes them shipped; the half that *reads* them did not, and
 * the gap was structural rather than an oversight. The only decrypting
 * function lived in `src/app/admin/_lib/integrations-admin.ts`, which opens
 * with `import "server-only"` and pulls in `requireCapability`, `mutateAs` and
 * the whole admin module graph. So any runtime caller had three options:
 *
 *   1. import the admin module — which drags the admin graph into a public
 *      route and, from a CLI script, dies on `server-only` outright;
 *   2. re-implement decryption — a second copy of a crypto path, which is how
 *      two implementations drift until one of them is wrong about padding;
 *   3. keep reading `process.env`.
 *
 * Everything chose (3). A `grep` for `secretsEncrypted` across `src/lib` and
 * `src/app/api` returned nothing: the hub was a well-tested write-only vault,
 * and the application still ran entirely on `.env`. An operator could rotate a
 * key in the console, see a green health badge, and change nothing about what
 * the server actually used.
 *
 * This module is option (4): the read path, in a neutral place, with no admin
 * imports and no `server-only` marker — the `scripts/gsc/*` tools are legitimate
 * callers and `server-only` throws for them at import time.
 *
 * ## What it deliberately does not do
 *
 * No capability check. This is not a surface; it is the server fetching its own
 * configuration, the same trust level as reading `process.env`. The gate
 * belongs on the console that edits the row, which already has one.
 *
 * No caching. A rotation has to take effect on the next request, and a process
 * cache would make "I rotated the key and it still used the old one" a bug
 * class with no visible cause. Prisma holds the connection; one indexed lookup
 * on a unique key is not the cost worth that risk.
 *
 * It fails closed and quiet: every failure path returns `null` so the caller
 * falls back to `.env`, because a credential store that throws takes down pages
 * that were working before it existed.
 */

import { prisma } from "@/lib/db";

import { decryptSecrets, readIntegrationKey } from "./crypto";

export type StoredIntegration = {
  /** Non-secret settings — property URLs, regions, bucket names. */
  config: Record<string, string>;
  /** Decrypted secrets. Never log this object; use `redact` from `./crypto`. */
  secrets: Record<string, string>;
};

/**
 * Prisma raises these when the Phase 10 migration has not been applied yet.
 *
 * Matched by code, never by message: the message is localised and reworded
 * between Prisma releases, and a store that stops working after a patch
 * upgrade because a string changed is worse than no store. P2021 is a missing
 * table, P2022 a missing column; 42703 is Postgres's own undefined_column,
 * which arrives when a raw query reaches the same unmigrated schema.
 */
const NOT_MIGRATED = new Set(["P2021", "P2022", "42703"]);

function isNotMigrated(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && NOT_MIGRATED.has(code);
}

/**
 * The stored credential for one provider, or null.
 *
 * Null means "ask `.env` instead" and covers every reason uniformly: no row,
 * no `INTEGRATION_ENCRYPTION_KEY`, the table not migrated, a blob that will not
 * decrypt. The caller cannot act differently on any of them — all four mean
 * the console is not the source of truth yet — and distinguishing them here
 * would only invite a caller to throw on one.
 */
export async function loadIntegration(providerKey: string): Promise<StoredIntegration | null> {
  let key: Buffer;
  try {
    key = readIntegrationKey(process.env.INTEGRATION_ENCRYPTION_KEY);
  } catch {
    // No key configured, or a malformed one. Either way nothing in the store
    // is readable, and that is the expected state before the cutover.
    return null;
  }

  let row: { config: unknown; secretsEncrypted: Uint8Array | null; status: string | null } | null;
  try {
    row = await prisma.integration.findUnique({
      where: { key: providerKey },
      select: { config: true, secretsEncrypted: true, status: true },
    });
  } catch (error) {
    if (isNotMigrated(error)) return null;
    throw error;
  }

  if (!row) return null;

  // A provider an operator has explicitly disabled must not be used, even
  // though its secrets are still stored and still decryptable. Returning null
  // falls back to `.env`, which is the honest behaviour: "disabled here" is a
  // statement about this store, not a demand that the feature go dark.
  if (row.status === "disabled") return null;

  let secrets: Record<string, string>;
  try {
    secrets = decryptSecrets(row.secretsEncrypted, key);
  } catch {
    // A wrong key or a corrupt blob. The console surfaces this as
    // `secretsUnreadable`; here it is just another reason to use `.env`.
    return null;
  }

  return { config: asStringMap(row.config), secrets };
}

/**
 * One secret, or null.
 *
 * The common case — a caller wants `GSC_SERVICE_ACCOUNT_JSON` and nothing
 * else — without every call site repeating the null-check dance.
 */
export async function loadIntegrationSecret(
  providerKey: string,
  field: string,
): Promise<string | null> {
  const stored = await loadIntegration(providerKey);
  const value = stored?.secrets[field]?.trim();
  return value ? value : null;
}

/**
 * `config` is `Json`, so Prisma types it as `JsonValue` and it can legitimately
 * be an array, a number or null. Flattened to strings here rather than at each
 * call site, and non-string values are dropped rather than coerced: a config
 * that round-trips `"false"` out of `false` is how a feature flag reads as
 * enabled.
 */
function asStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [field, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "string") out[field] = raw;
  }
  return out;
}
