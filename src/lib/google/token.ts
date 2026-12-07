import { createSign } from "node:crypto";

/**
 * Signing a Google service-account JWT and trading it for an access token.
 *
 * Extracted from `src/lib/gsc/client.ts` when the GA4 panel needed the same
 * forty lines. The alternative was a second copy of an RS256 signing path,
 * which is the kind of duplication that stays identical for a month and then
 * diverges on the detail that matters — the `\n`-repair, the pre-flight signing
 * failure, the 60-second expiry margin — in the copy nobody is testing.
 *
 * Scope-keyed cache, not one token: `webmasters` and `analytics.readonly` are
 * different grants, and a single slot would have each call evicting the other's
 * token and re-minting on every request.
 */

export class GoogleAuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

export type GoogleServiceAccount = {
  client_email: string;
  private_key: string;
};

const b64 = (input: string | Buffer) =>
  Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

type Token = { value: string; expiresAt: number };

/**
 * Keyed by scope **and** by the signing identity.
 *
 * The identity is in the key because a rotation changes the account without
 * changing the scope: keyed on scope alone, a freshly rotated credential would
 * keep serving the previous key's token for up to 55 minutes, and the console
 * would report a successful rotation that had not taken effect. The email is
 * enough — it changes when the service account does, and it is not a secret.
 */
const tokens = new Map<string, Token>();

/** For tests, and for a credential rotation that must take effect now. */
export function clearGoogleTokens(): void {
  tokens.clear();
}

/**
 * A bearer token for this account and scope, cached for 55 of its 60 minutes.
 *
 * Throws `GoogleAuthError` rather than returning null: the caller has already
 * decided it has a credential, so a failure here is a real fault with a
 * status worth reporting — and every caller wraps it into its own result type.
 */
export async function mintGoogleToken(
  account: GoogleServiceAccount,
  scope: string,
  refusedMessage: string,
): Promise<string> {
  const cacheKey = `${account.client_email}\u0000${scope}`;
  const cached = tokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;

  const now = Math.floor(Date.now() / 1000);
  const claim = {
    iss: account.client_email,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(JSON.stringify(claim))}`;

  let signature: string;
  try {
    signature = b64(createSign("RSA-SHA256").update(unsigned).sign(account.private_key));
  } catch {
    // A truncated or re-wrapped PEM throws here, before any network call. Left
    // bare it surfaced as "Google could not be reached", which sends whoever is
    // on call to look at DNS instead of at the key.
    throw new GoogleAuthError(
      401,
      "The service-account key could not sign a request — it looks malformed or truncated. Replace the credential and try again.",
    );
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  const body = (await response.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number }
    | null;
  if (!body?.access_token) throw new GoogleAuthError(response.status || 401, refusedMessage);

  // Google's own `expires_in` when it sends one, minus a five-minute margin, so
  // a token is never presented in the window where it might already be stale.
  const lifetimeMs = Math.max(60_000, (Number(body.expires_in) || 3600) * 1000 - 5 * 60_000);
  tokens.set(cacheKey, { value: body.access_token, expiresAt: Date.now() + lifetimeMs });
  return body.access_token;
}
