import "server-only";

/**
 * Test connection: one real call per provider.
 *
 * Every probe makes an authenticated request to the provider's own API and
 * reports what came back in a sentence an operator can act on. None of them
 * sends an email, spends a token, moves money or writes anything; the TURN
 * test takes a relay and hands it straight back in the same exchange.
 *
 * "A real call" is the requirement and it is not pedantry: a probe that only
 * checks whether the fields are non-empty passes for a key that was revoked
 * last Tuesday, which is precisely the state somebody opens this page to find.
 *
 * ## Every message leaves here scrubbed
 *
 * Providers echo credentials back in their errors — Cloudinary puts the api_key
 * in "Invalid Signature for api_key=…", and a failed `fetch` stringifies the
 * URL it tried. So no probe returns a raw message: everything goes through
 * `safeErrorMessage(error, Object.values(secrets))`, and the result of this
 * function is stored in `Integration.lastError` and rendered. One missed path
 * here is a live API key in an HTML page.
 */
import { createHmac, createSign, createHash } from "node:crypto";

import { safeErrorMessage, scrub } from "./crypto";
import { providerDef, type IntegrationKey } from "./providers";
import { checkTurn } from "./turn";

export type ProbeResult = {
  ok: boolean;
  /** One sentence. Already scrubbed of every secret. */
  message: string;
  /** Round-trip time, so a slow provider is visible before it is a dead one. */
  ms: number;
};

/** Nothing waits on a third party for longer than this. */
const TIMEOUT_MS = 10_000;

async function call(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<{ status: number; body: string }> {
  const { timeoutMs = TIMEOUT_MS, ...rest } = init;
  const response = await fetch(url, {
    ...rest,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Capped: a provider answering with a 4MB HTML error page must not be
  // read into memory, stored in lastError and rendered.
  const body = (await response.text().catch(() => "")).slice(0, 2000);
  return { status: response.status, body };
}

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

/**
 * A Google access token from a service-account JSON, signed here.
 *
 * `googleapis` is installed and could do this, but it pulls google-auth-library
 * and a disk-cached token store into an admin server action to make one HTTP
 * call. The JWT grant is a signed header, a signed claim set and a POST, and
 * node:crypto signs RS256 directly — the lazier option is also the smaller one.
 *
 * Signing the assertion at all is what makes this a real test: a malformed or
 * revoked key fails here, before any product API is touched.
 */
async function googleAccessToken(serviceAccountJson: string, scope: string): Promise<string> {
  let account: { client_email?: unknown; private_key?: unknown };
  try {
    account = JSON.parse(serviceAccountJson) as typeof account;
  } catch {
    throw new Error("The service account JSON could not be parsed. Paste the whole file, braces included.");
  }
  const email = typeof account.client_email === "string" ? account.client_email : "";
  const privateKey = typeof account.private_key === "string" ? account.private_key : "";
  if (!email || !privateKey) {
    throw new Error(
      "That JSON has no client_email or private_key, so it is not a service-account key file. Download a new key from the service account in Google Cloud.",
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: email,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 300,
    iat: now,
  })}`;

  let signature: string;
  try {
    signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey.replace(/\\n/g, "\n"), "base64url");
  } catch {
    throw new Error(
      "The private key in that service account JSON could not be used to sign. It is usually a key whose newlines were lost on the way into an environment variable.",
    );
  }

  const { status, body } = await call("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }).toString(),
  });

  const token = (() => {
    try {
      return (JSON.parse(body) as { access_token?: unknown }).access_token;
    } catch {
      return undefined;
    }
  })();

  if (status !== 200 || typeof token !== "string") {
    throw new Error(
      `Google refused the service account (HTTP ${status}). The usual causes are a disabled key, a deleted service account, or the Cloud project having the API switched off.`,
    );
  }
  return token;
}

/**
 * A Google access token from an OAuth client and its refresh token — the shape
 * of DCC_GOOGLE_CREDENTIALS_JSON. The refresh grant is the real test: a revoked
 * token, a deleted client or a consent screen left in testing (whose tokens
 * expire after seven days) all fail here.
 */
async function googleRefreshedToken(credentialsJson: string): Promise<string> {
  let creds: { client_id?: unknown; client_secret?: unknown; refresh_token?: unknown };
  try {
    creds = JSON.parse(credentialsJson) as typeof creds;
  } catch {
    throw new Error("The credentials JSON could not be parsed. Paste the whole value, braces included.");
  }
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const clientId = text(creds.client_id);
  const clientSecret = text(creds.client_secret);
  const refreshToken = text(creds.refresh_token);
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "That JSON needs client_id, client_secret and refresh_token — the shape of DCC_GOOGLE_CREDENTIALS_JSON. A service-account key file cannot invite attendees to a Meet, so it is not accepted here.",
    );
  }

  const { status, body } = await call("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }).toString(),
  });

  const token = (() => {
    try {
      return (JSON.parse(body) as { access_token?: unknown }).access_token;
    } catch {
      return undefined;
    }
  })();

  if (status !== 200 || typeof token !== "string") {
    throw new Error(
      `Google refused the refresh token (HTTP ${status}). It has been revoked, the OAuth client was deleted, or the consent screen is still in testing and the token expired.`,
    );
  }
  return token;
}

/**
 * AWS SigV4 for a bodyless GET/HEAD.
 *
 * Thirty lines of node:crypto, and it is the only way to prove an S3 key pair
 * works — S3 has no unauthenticated endpoint that distinguishes a valid key
 * from an invalid one.
 */
export function sigV4Headers(input: {
  method: string;
  host: string;
  path: string;
  /** Canonical query string: keys sorted, RFC 3986 encoded. Send the URL with exactly this string. */
  query?: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Record<string, string> {
  const now = new Date();
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  const date = amzDate.slice(0, 8);
  const emptyHash = createHash("sha256").update("").digest("hex");

  const canonicalHeaders = `host:${input.host}\nx-amz-content-sha256:${emptyHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    input.method,
    input.path,
    input.query ?? "",
    canonicalHeaders,
    signedHeaders,
    emptyHash,
  ].join("\n");

  const scope = `${date}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");

  const hmac = (key: Buffer | string, value: string) => createHmac("sha256", key).update(value).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), input.service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

  return {
    "x-amz-date": amzDate,
    "x-amz-content-sha256": emptyHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

type Probe = (
  config: Record<string, string>,
  secrets: Record<string, string>,
) => Promise<{ ok: boolean; message: string }>;

const PROBES: Record<IntegrationKey, Probe> = {
  async razorpay(_config, secrets) {
    const { status, body } = await call("https://api.razorpay.com/v1/payments?count=1", {
      headers: { authorization: basic(secrets.keyId ?? "", secrets.keySecret ?? "") },
    });
    if (status === 200) return { ok: true, message: "Razorpay accepted these keys and returned the payments list." };
    if (status === 401) {
      return {
        ok: false,
        message:
          "Razorpay rejected the key id and secret (HTTP 401). Check you have not pasted the test keys into live, or the other way round — the id starts rzp_live_ or rzp_test_.",
      };
    }
    return { ok: false, message: `Razorpay answered HTTP ${status}. ${describe(body)}` };
  },

  async ses(config, secrets) {
    // The stored SMTP password survives a host change (blank secret = "not
    // touched"), and verify() authenticates. So the probe only ever talks to
    // SES itself: anywhere else would be handed the production credentials.
    const host = (config.host ?? "").trim();
    if (!/^email-smtp(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com$/i.test(host)) {
      return {
        ok: false,
        message: `"${host}" is not an Amazon SES SMTP endpoint, so nothing was sent to it. It looks like email-smtp.ap-south-1.amazonaws.com.`,
      };
    }
    // nodemailer is already a dependency and already the SES transport; its
    // `verify()` opens the SMTP session, runs STARTTLS and authenticates,
    // without sending anything. That is the whole test.
    const nodemailer = (await import("nodemailer")).default;
    const transport = nodemailer.createTransport({
      host,
      port: Number(config.port) || 587,
      secure: false,
      // No AUTH over a plaintext session, whatever the server advertises.
      requireTLS: true,
      auth: { user: secrets.user ?? "", pass: secrets.pass ?? "" },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
    });
    try {
      await transport.verify();
      const topic = config.snsTopicArn?.trim();
      return {
        ok: true,
        message: topic
          ? "SES accepted these SMTP credentials, and bounce notifications are pointed at a topic."
          : "SES accepted these SMTP credentials. No SNS topic ARN is set, so bounces and complaints are not being recorded — the suppression list will stay empty and the bounce rate will climb.",
      };
    } finally {
      transport.close();
    }
  },

  async gsc(config, secrets) {
    const token = await googleAccessToken(
      secrets.serviceAccountJson ?? "",
      "https://www.googleapis.com/auth/webmasters.readonly",
    );
    const { status, body } = await call("https://www.googleapis.com/webmasters/v3/sites", {
      headers: { authorization: `Bearer ${token}` },
    });
    if (status !== 200) {
      return { ok: false, message: `Search Console answered HTTP ${status}. ${describe(body)}` };
    }
    const wanted = config.siteUrl?.trim();
    const owned = ((): string[] => {
      try {
        const entries = (JSON.parse(body) as { siteEntry?: Array<{ siteUrl?: unknown }> }).siteEntry ?? [];
        return entries.map((entry) => String(entry.siteUrl ?? "")).filter(Boolean);
      } catch {
        return [];
      }
    })();
    if (wanted && !owned.includes(wanted)) {
      return {
        ok: false,
        message: `The service account works, but it does not have access to ${wanted}. It can see: ${owned.join(", ") || "no properties at all"}. Add its client_email as a user on that property in Search Console.`,
      };
    }
    return {
      ok: true,
      message: `Search Console accepted the service account. It owns ${owned.length} ${owned.length === 1 ? "property" : "properties"}.`,
    };
  },

  async ga4(config, secrets) {
    const token = await googleAccessToken(
      secrets.serviceAccountJson ?? "",
      "https://www.googleapis.com/auth/analytics.readonly",
    );
    const property = (config.propertyId ?? "").replace(/^properties\//, "");
    const { status, body } = await call(
      `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(property)}/metadata`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (status === 200) return { ok: true, message: `GA4 property ${property} answered with its metadata.` };
    if (status === 403) {
      return {
        ok: false,
        message: `The service account is valid but has no access to GA4 property ${property}. Add its client_email as a Viewer under Admin → Property access management.`,
      };
    }
    return { ok: false, message: `GA4 answered HTTP ${status}. ${describe(body)}` };
  },

  async "google-calendar"(config, secrets) {
    // The credential the demo scheduler signs with: an OAuth client and its
    // refresh token (src/lib/google-calendar.ts), not a service account, which
    // cannot invite attendees — so a green test here means a Meet link can be made.
    const token = await googleRefreshedToken(secrets.credentialsJson ?? "");
    const calendar = config.calendarId?.trim() || "primary";
    const { status, body } = await call(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar)}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (status === 200) {
      return { ok: true, message: `Google accepted the refresh token, and the calendar ${calendar} is readable by that account.` };
    }
    if (status === 404) {
      return {
        ok: false,
        message: `The refresh token works, but the account behind it cannot see a calendar called ${calendar}. Use "primary", or the id of a calendar that account owns or has been shared.`,
      };
    }
    return { ok: false, message: `Google Calendar answered HTTP ${status}. ${describe(body)}` };
  },

  async s3(config, secrets) {
    const bucket = config.bucket ?? "";
    const region = config.region ?? "";
    const host = `${bucket}.s3.${region}.amazonaws.com`;
    const { status, body } = await call(`https://${host}/`, {
      method: "HEAD",
      headers: sigV4Headers({
        method: "HEAD",
        host,
        path: "/",
        region,
        service: "s3",
        accessKeyId: secrets.accessKeyId ?? "",
        secretAccessKey: secrets.secretAccessKey ?? "",
      }),
    });
    if (status === 200) return { ok: true, message: `The bucket ${bucket} exists in ${region} and this key pair can read it.` };
    if (status === 403) {
      return {
        ok: false,
        message: `AWS rejected the signature or the permissions for ${bucket} (HTTP 403). Either the secret access key is wrong, or this IAM user has no s3:ListBucket on that bucket.`,
      };
    }
    if (status === 404) {
      return { ok: false, message: `No bucket named ${bucket} exists in ${region}. Check the region — a bucket in the wrong region answers 404, not a redirect.` };
    }
    if (status === 301) {
      return { ok: false, message: `The bucket ${bucket} exists but not in ${region}. AWS answered with a permanent redirect, which means the region here is wrong.` };
    }
    return { ok: false, message: `S3 answered HTTP ${status}. ${describe(body)}` };
  },

  async cloudinary(config, secrets) {
    const cloud = config.cloudName ?? "";
    const { status, body } = await call(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/usage`, {
      headers: { authorization: basic(secrets.apiKey ?? "", secrets.apiSecret ?? "") },
    });
    if (status === 200) return { ok: true, message: `Cloudinary accepted this key pair for the cloud "${cloud}".` };
    if (status === 401) {
      return { ok: false, message: `Cloudinary rejected the API key and secret for the cloud "${cloud}" (HTTP 401).` };
    }
    if (status === 404) {
      return { ok: false, message: `Cloudinary has no cloud named "${cloud}". It is the Cloud name on the dashboard, not the account name.` };
    }
    return { ok: false, message: `Cloudinary answered HTTP ${status}. ${describe(body)}` };
  },

  async turnstile(_config, secrets) {
    // Cloudflare answers with a DIFFERENT error code depending on which half is
    // wrong, so a deliberately invalid token is a genuine test of the secret:
    // "invalid-input-response" means the secret was accepted and only the token
    // was bad, which is exactly what we sent.
    const { status, body } = await call("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret: secrets.secretKey ?? "",
        response: "integration-hub-connection-test",
      }).toString(),
    });
    let codes: string[] = [];
    try {
      codes = ((JSON.parse(body) as { "error-codes"?: unknown })["error-codes"] as string[]) ?? [];
    } catch {
      return { ok: false, message: `Cloudflare answered HTTP ${status} with something that was not JSON.` };
    }
    if (codes.includes("invalid-input-secret") || codes.includes("missing-input-secret")) {
      return { ok: false, message: "Cloudflare rejected this secret key. Every form submission on the site is currently being refused." };
    }
    if (codes.includes("invalid-input-response")) {
      return { ok: true, message: "Cloudflare accepted the secret key and rejected only the deliberately invalid test token, which is the correct answer." };
    }
    return { ok: false, message: `Cloudflare answered with ${codes.join(", ") || "no error codes"} (HTTP ${status}), which is not a reply this test understands.` };
  },

  async llm(config, secrets) {
    const anthropic = (config.provider ?? "openai").toLowerCase() === "anthropic";
    const { status, body } = await call(
      anthropic ? "https://api.anthropic.com/v1/models" : "https://api.openai.com/v1/models",
      {
        headers: anthropic
          ? { "x-api-key": secrets.apiKey ?? "", "anthropic-version": "2023-06-01" }
          : { authorization: `Bearer ${secrets.apiKey ?? ""}` },
      },
    );
    const name = anthropic ? "Anthropic" : "OpenAI";
    if (status === 200) return { ok: true, message: `${name} accepted this API key and listed its models. No tokens were spent.` };
    if (status === 401) return { ok: false, message: `${name} rejected this API key (HTTP 401). It has been revoked, or it belongs to a different organisation.` };
    if (status === 429) return { ok: false, message: `${name} accepted the key but the account is rate limited or out of credit (HTTP 429).` };
    return { ok: false, message: `${name} answered HTTP ${status}. ${describe(body)}` };
  },

  async sentry(config, secrets) {
    const org = config.organisation ?? "";
    const { status, body } = await call(
      `https://sentry.io/api/0/organizations/${encodeURIComponent(org)}/projects/`,
      { headers: { authorization: `Bearer ${secrets.authToken ?? ""}` } },
    );
    if (status === 200) return { ok: true, message: `Sentry accepted the auth token for the organisation "${org}".` };
    if (status === 401) return { ok: false, message: "Sentry rejected this auth token (HTTP 401)." };
    if (status === 403) return { ok: false, message: `The token is valid but lacks the org:read scope for "${org}" (HTTP 403).` };
    if (status === 404) return { ok: false, message: `Sentry has no organisation with the slug "${org}". It is the slug in the URL, not the display name.` };
    return { ok: false, message: `Sentry answered HTTP ${status}. ${describe(body)}` };
  },

  async livekit(config, secrets) {
    let endpoint: URL;
    try {
      const server = new URL((config.url ?? "").trim());
      if (!["ws:", "wss:", "http:", "https:"].includes(server.protocol)) throw new Error("not a LiveKit scheme");
      // The REST API is https on the same host that browsers reach over wss.
      endpoint = new URL("/twirp/livekit.RoomService/ListRooms", server.href.replace(/^ws/, "http"));
    } catch {
      return {
        ok: false,
        message: `"${config.url ?? ""}" is not a LiveKit server address. It starts wss://, and on LiveKit Cloud it is wss://<project>.livekit.cloud.`,
      };
    }

    // Signed here, for the reason the Google grant above is: one header, one
    // claim set, one HMAC. The SDK's AccessToken would also quietly swap in
    // LIVEKIT_API_KEY from .env for a blank key, and this would then test the
    // environment's credential under the hub's name.
    const now = Math.floor(Date.now() / 1000);
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({
      iss: secrets.apiKey ?? "",
      nbf: now,
      exp: now + 60,
      // Listing rooms and nothing else: this token cannot create, join or end one.
      video: { roomList: true },
    })}`;
    const token = `${unsigned}.${createHmac("sha256", secrets.apiSecret ?? "").update(unsigned).digest("base64url")}`;

    const { status, body } = await call(endpoint.href, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      // A name no room has: the answer proves the key pair works without
      // carrying back the names of classes that are live right now.
      body: JSON.stringify({ names: ["ibgram-connection-test"] }),
    });
    if (status === 200) {
      return { ok: true, message: `LiveKit at ${endpoint.host} accepted this key pair and answered with its room list.` };
    }
    if (status === 401) {
      return {
        ok: false,
        message: `LiveKit at ${endpoint.host} refused the token (HTTP 401). ${describe(body)} The key or the secret is wrong, or they belong to two different keys.`,
      };
    }
    return { ok: false, message: `LiveKit answered HTTP ${status}. ${describe(body)}` };
  },

  async turn(config, secrets) {
    return checkTurn(config.urls ?? "", secrets.username ?? "", secrets.credential ?? "", TIMEOUT_MS);
  },
};

/** A provider's error body, trimmed to something a sentence can hold. */
function describe(body: string): string {
  const text = body.trim();
  if (!text) return "It sent no detail back.";
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const message =
      (parsed.message as string) ??
      ((parsed.error as { description?: string; message?: string })?.description ??
        (parsed.error as { description?: string; message?: string })?.message) ??
      (typeof parsed.error === "string" ? parsed.error : undefined) ??
      (parsed.detail as string);
    if (typeof message === "string" && message) return `It said: ${message.slice(0, 240)}`;
  } catch {
    // Not JSON. Fall through to the raw snippet.
  }
  return `It said: ${text.replace(/\s+/g, " ").slice(0, 240)}`;
}

/**
 * Run a provider's connection test.
 *
 * Never throws: a probe is a diagnostic, and an exception escaping it would
 * turn "your Cloudinary secret is wrong" into a 500 on the integrations page.
 */
export async function probeIntegration(
  key: string,
  config: Record<string, string>,
  secrets: Record<string, string>,
): Promise<ProbeResult> {
  const started = Date.now();
  const values = Object.values(secrets);
  const provider = providerDef(key);
  const probe = provider ? PROBES[provider.key] : undefined;

  if (!provider || !probe) {
    return { ok: false, message: `No connection test is defined for "${key}".`, ms: 0 };
  }

  try {
    const result = await probe(config, secrets);
    // Scrubbed even on the success path: a probe's own happy message can echo
    // a config value, and a config value can be pasted into the wrong box.
    return { ok: result.ok, message: scrub(result.message, values), ms: Date.now() - started };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      message: timedOut
        ? `${provider.name} did not answer within ${TIMEOUT_MS / 1000} seconds. It is either down or this server cannot reach it.`
        : safeErrorMessage(error, values),
      ms: Date.now() - started,
    };
  }
}
