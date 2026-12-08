/**
 * The integrations hub, as the running app reads it.
 *
 * `store.ts` decrypts one provider's row. This is what a consumer calls in
 * place of `process.env`, with `.env` kept as the fallback, so nothing breaks
 * before an operator moves a credential in: a saved row starts switched off,
 * and `loadIntegration` ignores a disabled one.
 *
 * Two rules.
 *
 * **A set of fields comes from one place.** A Razorpay key id from the hub with
 * a secret from `.env` is a pair that cannot sign anything, and an SMTP user
 * from one with a password from the other fails authentication with an error
 * that names neither. So `storedFields` hands back the row only when it holds
 * every field the caller needs, and the caller then takes ALL of them from it;
 * otherwise all of them come from `.env`, exactly as before the hub existed.
 *
 * **It never throws.** No key, no row, an unmigrated table, a database that did
 * not answer: each one means "use `.env`".
 *
 * The store is imported lazily, and only when `INTEGRATION_ENCRYPTION_KEY` is
 * set. A server still running on `.env` pays nothing, and the modules that
 * import this one (mail, uploads, the AI config) stay free of Prisma at import
 * time — `scripts/ai-check.ts` reaches them outside Next, where `@/lib/db`'s
 * `server-only` marker throws.
 */
import type { StoredIntegration } from "./store";

/** Providers already reported as unreadable, so an outage logs once per process, not per email. */
const warned = new Set<string>();

/**
 * The row's config and secrets as one map, or null when the row does not hold
 * every field in `required`.
 *
 * Blank values count as absent: an operator who cleared a field gets `.env`,
 * not a credential that is present and empty.
 */
export async function storedFields(
  provider: string,
  required: readonly string[],
): Promise<Record<string, string> | null> {
  if (!process.env.INTEGRATION_ENCRYPTION_KEY?.trim()) return null;

  let row: StoredIntegration | null;
  try {
    const { loadIntegration } = await import("./store");
    row = await loadIntegration(provider);
  } catch (error) {
    // `loadIntegration` already returns null for every "not set up yet" case,
    // so what reaches here is a database that did not answer. `.env` is the
    // answer the app gave before the hub, and the right one during an outage.
    if (!warned.has(provider)) {
      warned.add(provider);
      console.warn(
        `[integrations] the ${provider} row could not be read, so .env is in use: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return null;
  }
  if (!row) return null;

  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...row.config, ...row.secrets })) {
    const trimmed = value.trim();
    if (trimmed) fields[name] = trimmed;
  }
  return required.every((name) => fields[name]) ? fields : null;
}

/** One field from the hub, else the environment variable it replaces. Null when neither is set. */
export async function secretOr(provider: string, field: string, envName: string): Promise<string | null> {
  const row = await storedFields(provider, [field]);
  return row?.[field] ?? (process.env[envName]?.trim() || null);
}

/**
 * The Razorpay key pair, both halves from one place.
 *
 * Here rather than in `src/lib/razorpay.ts` because six places need it — the
 * API client, two checkouts that hand the key id to the browser, the tutor
 * subscription checkout, the refund desk and the reconciliation run — and the
 * key id sent to Checkout must belong to the same account that created the
 * order. Tests across the app mock `@/lib/razorpay` wholesale; this module they
 * leave alone, so each of them still sees `.env`.
 */
export async function razorpayKeys(): Promise<{ keyId: string; keySecret: string } | null> {
  const row = await storedFields("razorpay", ["keyId", "keySecret"]);
  const keyId = row ? row.keyId : process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = row ? row.keySecret : process.env.RAZORPAY_KEY_SECRET?.trim();
  return keyId && keySecret ? { keyId, keySecret } : null;
}

/**
 * The Cloudinary account uploads go to, cloud name and unsigned preset from one
 * place. Either may be missing; the uploader refuses without both.
 */
export async function cloudinaryAccount(): Promise<{ cloudName?: string; uploadPreset?: string }> {
  const row = await storedFields("cloudinary", ["cloudName", "uploadPreset"]);
  if (row) return { cloudName: row.cloudName, uploadPreset: row.uploadPreset };
  return {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME?.trim() || undefined,
    uploadPreset: process.env.CLOUDINARY_UPLOAD_PRESET?.trim() || undefined,
  };
}
