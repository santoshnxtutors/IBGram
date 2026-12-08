/**
 * The provider catalogue.
 *
 * Pure data, no imports — so a client component can render a provider's name
 * and field list without touching anything that carries `server-only`. (This
 * is the "third file with no server-only" rule: `providers.ts` is shared,
 * `probe.ts` and `store.ts` are not.)
 *
 * `envNames` is not decoration. It is the list this hub is replacing, and the
 * integrations page shows it so an operator can see which of the 73 secrets in
 * `.env` a row has taken over — otherwise a credential gets set in two places
 * and the one that loses is the one nobody is looking at.
 */

export const INTEGRATION_KEYS = [
  "gsc",
  "ga4",
  "razorpay",
  "ses",
  "s3",
  "google-calendar",
  "cloudinary",
  "turnstile",
  "llm",
  "sentry",
  "livekit",
  "turn",
] as const;

export type IntegrationKey = (typeof INTEGRATION_KEYS)[number];

export type ConfigField = {
  key: string;
  label: string;
  placeholder?: string;
  /** The probe cannot run without it. */
  required?: boolean;
  help?: string;
};

export type SecretField = {
  key: string;
  label: string;
  required?: boolean;
  help?: string;
};

export type ProviderDef = {
  key: IntegrationKey;
  name: string;
  /** One sentence: what breaks here if this provider is down. */
  blurb: string;
  configFields: ConfigField[];
  secretFields: SecretField[];
  /** The `.env` names this row replaces. */
  envNames: string[];
  /** What the Test connection button actually calls, in words. */
  probeDescription: string;
  /** Does this provider deliver inbound webhooks to us? */
  inboundSource?: "razorpay" | "ses";
  /**
   * The running app reads this row ahead of `envNames` (`loadIntegration`).
   *
   * Absent means the row is a stored, tested copy and the app still runs on
   * `.env`, so removing those variables breaks the feature. Set it in the
   * change that adds the reader, never before: a card that claims a reader
   * which does not exist tells an operator a live secret is safe to delete.
   */
  readAtRuntime?: true;
  /**
   * Who still reads `envNames` straight from `.env` even when this row is live,
   * as a phrase ("the backend's mailer, …"). Present means the app prefers the
   * row but those variables must stay set: the page says so instead of telling
   * an operator to delete them.
   */
  envStillNeededBy?: string;
};

export const PROVIDERS: readonly ProviderDef[] = [
  {
    key: "razorpay",
    name: "Razorpay",
    blurb: "Takes every payment. A dropped webhook here is a payment that silently never recorded.",
    configFields: [],
    secretFields: [
      { key: "keyId", label: "Key id", required: true, help: "rzp_live_… from Settings → API Keys." },
      { key: "keySecret", label: "Key secret", required: true },
      {
        key: "webhookSecret",
        label: "Webhook secret",
        help: "Set on the webhook itself, under Settings → Webhooks. Without it every delivery is rejected.",
      },
      {
        key: "subscriptionWebhookSecret",
        label: "Teacher Pro webhook secret",
        help: "Only if /api/webhooks/razorpay-subscription is its own webhook with its own secret. Blank means it shares the one above.",
      },
    ],
    envNames: [
      "RAZORPAY_KEY_ID",
      "RAZORPAY_KEY_SECRET",
      "RAZORPAY_WEBHOOK_SECRET",
      "RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET",
    ],
    probeDescription: "Lists one payment from the live API with these credentials.",
    inboundSource: "razorpay",
    readAtRuntime: true,
  },
  {
    key: "ses",
    name: "Amazon SES",
    blurb: "Sends every transactional email, and posts bounces back as SNS notifications.",
    configFields: [
      { key: "host", label: "SMTP host", placeholder: "email-smtp.ap-south-1.amazonaws.com", required: true },
      { key: "port", label: "SMTP port", placeholder: "587", required: true },
      {
        key: "snsTopicArn",
        label: "SNS topic ARN",
        help: "The topic SES publishes Bounce and Complaint notifications to. Deliveries from any other topic are refused.",
      },
    ],
    secretFields: [
      { key: "user", label: "SMTP username", required: true },
      { key: "pass", label: "SMTP password", required: true },
    ],
    envNames: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SES_SNS_TOPIC_ARN"],
    probeDescription: "Opens an SMTP session and authenticates, without sending anything.",
    inboundSource: "ses",
    readAtRuntime: true,
    envStillNeededBy:
      "the scheduled-report sender (scripts/reports/run-due.mjs) still reads SMTP_* itself; the backend's mailer (sign-up, password and booking emails) reads this row too",
  },
  {
    key: "livekit",
    name: "LiveKit",
    blurb: "Carries the audio and video of every Studio class. Without a working key pair nobody can enter a classroom.",
    configFields: [
      {
        key: "url",
        label: "Server URL",
        placeholder: "wss://ibgram.livekit.cloud",
        required: true,
        help: "The wss:// address of the LiveKit project. Public: every browser that joins a class is sent it.",
      },
    ],
    secretFields: [
      { key: "apiKey", label: "API key", required: true },
      {
        key: "apiSecret",
        label: "API secret",
        required: true,
        help: "Created together with the key, and shown once. A secret from one key with the id of another fails the test.",
      },
    ],
    envNames: ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"],
    probeDescription:
      "Signs a one-minute admin token with the key pair and asks the server for its room list. Nothing is created or joined.",
    readAtRuntime: true,
  },
  {
    key: "turn",
    name: "TURN relay",
    blurb:
      "Relays class media for a student whose network blocks a direct connection. LiveKit Cloud runs its own; this slot is for a TURN server you host, and it is your LiveKit server's config that uses it — nothing in this app reads it.",
    configFields: [
      {
        key: "urls",
        label: "TURN URLs",
        placeholder: "turn:turn.ibgram.com:3478, turns:turn.ibgram.com:5349?transport=tcp",
        required: true,
        help: "One or more, separated by commas. Every one is tested.",
      },
    ],
    secretFields: [
      { key: "username", label: "Username", required: true },
      {
        key: "credential",
        label: "Credential",
        required: true,
        help: "The long-term password for that username. A coturn static-auth-secret is a different kind of credential and cannot be tested here.",
      },
    ],
    envNames: [],
    probeDescription:
      "Asks every URL for a relay with these credentials and hands it straight back. That proves this server can reach the relay and that the relay accepts the credential. Whether a student's own network can reach it, only their browser can show.",
  },
  {
    key: "gsc",
    name: "Google Search Console",
    blurb: "The impressions and position data behind every indexing decision.",
    configFields: [
      { key: "siteUrl", label: "Property", placeholder: "sc-domain:ibgram.com", required: true },
    ],
    secretFields: [
      {
        key: "serviceAccountJson",
        label: "Service account JSON",
        required: true,
        help: "Paste the whole file. This is what replaces Iamuseragent.json sitting in the repo root.",
      },
    ],
    envNames: ["GSC_SERVICE_ACCOUNT_JSON", "GSC_SITE_URL", "(Iamuseragent.json in the repo root)"],
    probeDescription: "Signs a token with the service account and lists the properties it owns.",
    readAtRuntime: true,
  },
  {
    key: "ga4",
    name: "Google Analytics 4",
    blurb: "Sessions and conversions. Nothing user-facing breaks when it is down.",
    configFields: [{ key: "propertyId", label: "Property id", placeholder: "123456789", required: true }],
    secretFields: [{ key: "serviceAccountJson", label: "Service account JSON", required: true }],
    envNames: ["GA4_SERVICE_ACCOUNT_JSON", "GA4_PROPERTY_ID"],
    probeDescription: "Reads the property's metadata with the service account.",
    readAtRuntime: true,
  },
  {
    key: "google-calendar",
    name: "Google Calendar",
    blurb:
      "The fallback for a demo with no Studio classroom: puts it on the calendar with a Meet link. Down means that demo is booked with no link, and the admin is told to send one by hand.",
    configFields: [
      { key: "calendarId", label: "Calendar id", placeholder: "primary", required: true },
    ],
    secretFields: [
      {
        key: "credentialsJson",
        label: "OAuth credentials JSON",
        required: true,
        help: 'The DCC_GOOGLE_CREDENTIALS_JSON value: {"client_id", "client_secret", "refresh_token"} for the Google account that owns the calendar. A service-account key cannot invite attendees, so it is not accepted.',
      },
    ],
    envNames: ["DCC_GOOGLE_CREDENTIALS_JSON", "DCC_GOOGLE_CALENDAR_ID", "DCC_GOOGLE_ENABLED"],
    probeDescription: "Exchanges the refresh token for an access token and reads the calendar the demos are written to.",
    readAtRuntime: true,
    envStillNeededBy:
      "the backend's booking flow (backend/src/lib/google-calendar.ts), which makes the Meet link when a tutor accepts a demo, still reads DCC_GOOGLE_* itself",
  },
  {
    key: "s3",
    name: "Amazon S3",
    blurb: "Object storage for uploads. Uploads currently go to local disk; this is the way off it.",
    configFields: [
      { key: "bucket", label: "Bucket", required: true },
      { key: "region", label: "Region", placeholder: "ap-south-1", required: true },
    ],
    secretFields: [
      { key: "accessKeyId", label: "Access key id", required: true },
      { key: "secretAccessKey", label: "Secret access key", required: true },
    ],
    envNames: [],
    probeDescription: "Signs a HEAD request for the bucket with SigV4.",
  },
  {
    key: "cloudinary",
    name: "Cloudinary",
    blurb: "Serves and transforms every image on the marketing site.",
    configFields: [
      { key: "cloudName", label: "Cloud name", required: true },
      {
        key: "uploadPreset",
        label: "Unsigned upload preset",
        help: "Uploads need it. Until it is set here, uploads keep using the cloud and preset in .env.",
      },
    ],
    secretFields: [
      { key: "apiKey", label: "API key", required: true },
      { key: "apiSecret", label: "API secret", required: true },
    ],
    envNames: ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_UPLOAD_PRESET"],
    probeDescription: "Reads the account's usage figures with the API key pair.",
    readAtRuntime: true,
  },
  {
    key: "turnstile",
    name: "Cloudflare Turnstile",
    blurb: "The bot check on every public form. A bad secret rejects every real submission.",
    configFields: [{ key: "siteKey", label: "Site key", help: "Public. Rendered in the browser." }],
    secretFields: [{ key: "secretKey", label: "Secret key", required: true }],
    envNames: ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"],
    probeDescription:
      "Sends a deliberately invalid token to siteverify. Cloudflare answers with a different error when the SECRET is wrong, which is what this reads.",
  },
  {
    key: "llm",
    name: "LLM provider",
    blurb: "Drafts replies and generated content. Degrades to manual work when it is down.",
    configFields: [
      {
        key: "provider",
        label: "Provider",
        placeholder: "openai",
        required: true,
        help: 'Either "openai" or "anthropic".',
      },
      { key: "model", label: "Model", placeholder: "gpt-4o-mini" },
    ],
    secretFields: [{ key: "apiKey", label: "API key", required: true }],
    // AI_REPLY_ENABLED is not here: it is a feature switch, not a credential, and no field replaces it.
    envNames: ["OPENAI_API_KEY", "OPENAI_MODEL", "GENAI_PROVIDER"],
    probeDescription: "Lists the models the key can reach. No tokens are spent.",
    readAtRuntime: true,
  },
  {
    key: "sentry",
    name: "Sentry",
    blurb: "Error reporting. Down means errors are only visible in the server log.",
    configFields: [
      { key: "organisation", label: "Organisation slug", required: true },
      { key: "dsn", label: "DSN", help: "Public. Safe to render." },
    ],
    secretFields: [
      { key: "authToken", label: "Auth token", required: true, help: "Needs the org:read scope." },
    ],
    envNames: [],
    probeDescription: "Lists the organisation's projects with the auth token.",
  },
];

const BY_KEY = new Map<string, ProviderDef>(PROVIDERS.map((provider) => [provider.key, provider]));

export function providerDef(key: string): ProviderDef | undefined {
  return BY_KEY.get(key);
}

export function isIntegrationKey(value: string): value is IntegrationKey {
  return BY_KEY.has(value);
}

/** Label for an unconfigured or unknown key, so a row never renders blank. */
export function providerName(key: string): string {
  return BY_KEY.get(key)?.name ?? key;
}

/** Which config fields a probe cannot run without. */
export function missingRequired(
  provider: ProviderDef,
  config: Record<string, unknown>,
  presentSecrets: ReadonlySet<string>,
): string[] {
  const gaps: string[] = [];
  for (const field of provider.configFields) {
    if (!field.required) continue;
    const value = config[field.key];
    if (typeof value !== "string" || !value.trim()) gaps.push(field.label);
  }
  for (const field of provider.secretFields) {
    if (!field.required) continue;
    if (!presentSecrets.has(field.key)) gaps.push(field.label);
  }
  return gaps;
}
