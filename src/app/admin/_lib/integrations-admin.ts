import "server-only";

/**
 * The integrations hub, server side.
 *
 * There are 73 secrets in `.env` and a Google Search Console siteOwner key
 * sitting as a loose file in the repo root. Everything here exists to get them
 * into one place with an owner, a health check and an audit trail.
 *
 * ## The one rule
 *
 * A secret goes in and never comes out. `loadIntegrations` selects
 * `secretsEncrypted` only to count the fields inside it and render a hint; no
 * function in this file returns a plaintext secret to a caller, and the only
 * place one is decrypted is immediately before it is handed to
 * `probeIntegration`, which hands it to the provider over TLS.
 *
 * If you add a function here, the test to apply is: could its return value be
 * JSON-stringified into a page? If a secret would survive that, it is wrong.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import {
  IntegrationKeyError,
  decryptSecrets,
  encryptSecrets,
  readIntegrationKey,
  safeErrorMessage,
  secretHint,
} from "@/lib/integrations/crypto";
import { recordOutbound } from "@/lib/integrations/inbox";
import { probeIntegration, type ProbeResult } from "@/lib/integrations/probe";
import {
  PROVIDERS,
  isIntegrationKey,
  missingRequired,
  providerDef,
  type IntegrationKey,
  type ProviderDef,
} from "@/lib/integrations/providers";
import {
  MAX_REPLAYS,
  razorpayOrderId,
  razorpayReplayPlan,
  replayRefusal,
  type StoredDelivery,
} from "@/lib/integrations/webhooks";

import { isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { mutateAs } from "./audit";

export class IntegrationsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationsError";
  }
}

/** Phase 10's migration has not run on this environment. */
const MIGRATION_PENDING =
  "The integrations tables are not on this environment yet — the migration has not run. Apply database/migrations/phase10/001-integrations.sql and reload.";

/**
 * Prisma's missing-COLUMN errors, by code, never by message text.
 *
 * Separate from `isMissingTableError` because the two mean different things to
 * an operator: a missing table is "Phase 10 has not been applied", a missing
 * column is "it was applied from an older copy of the file".
 */
function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2022" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingColumnError(cause));
}

/** The sentence for a schema that is not ready, or null if the error is real. */
export function schemaGap(error: unknown): string | null {
  if (isMissingTableError(error)) return MIGRATION_PENDING;
  if (isMissingColumnError(error)) {
    return "The integrations tables exist but are missing a column this page needs — the migration was applied from an older copy. Re-apply database/migrations/phase10/001-integrations.sql, which is safe to run twice.";
  }
  return null;
}

/** The encryption key, or the sentence explaining why the feature is off. */
function keyOrProblem(): { key: Buffer; problem: null } | { key: null; problem: string } {
  try {
    return { key: readIntegrationKey(process.env.INTEGRATION_ENCRYPTION_KEY), problem: null };
  } catch (error) {
    if (error instanceof IntegrationKeyError) return { key: null, problem: error.message };
    throw error;
  }
}

export type SecretState = {
  key: string;
  label: string;
  required: boolean;
  help?: string;
  /** "set · ends 9f2a · 32 characters", or "not set". Never the value. */
  hint: string;
  present: boolean;
};

export type IntegrationRow = {
  key: string;
  name: string;
  blurb: string;
  probeDescription: string;
  envNames: string[];
  /** A row exists in the database for this provider. */
  exists: boolean;
  status: "live" | "disabled" | "error";
  /** Non-secret settings only. */
  config: Record<string, string>;
  configFields: ProviderDef["configFields"];
  secrets: SecretState[];
  /** Required fields with nothing in them. A test cannot run until this is empty. */
  gaps: string[];
  lastCheckAt: Date | null;
  lastCheckOk: boolean | null;
  lastError: string | null;
  rotatedAt: Date | null;
  updatedAt: Date | null;
  /** Set when the stored blob could not be decrypted with the current key. */
  secretsUnreadable: string | null;
};

function asConfig(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [field, inner] of Object.entries(value as Record<string, unknown>)) {
    if (typeof inner === "string") out[field] = inner;
  }
  return out;
}

/**
 * Every provider in the catalogue, whether or not it has been configured.
 *
 * All ten are listed on purpose. A hub that shows only what somebody already
 * set up cannot answer the question it exists for — which of these is still
 * living in `.env`.
 */
export async function loadIntegrations(): Promise<{
  rows: IntegrationRow[];
  keyProblem: string | null;
  loadError: string | null;
}> {
  await requireCapability("integrations.manage");
  const { key, problem } = keyOrProblem();

  let stored: Array<{
    key: string;
    name: string;
    status: string;
    config: Prisma.JsonValue;
    secretsEncrypted: Uint8Array | null;
    lastCheckAt: Date | null;
    lastCheckOk: boolean | null;
    lastError: string | null;
    rotatedAt: Date | null;
    updatedAt: Date;
  }> = [];

  try {
    stored = await prisma.integration.findMany({
      select: {
        key: true,
        name: true,
        status: true,
        config: true,
        secretsEncrypted: true,
        lastCheckAt: true,
        lastCheckOk: true,
        lastError: true,
        rotatedAt: true,
        updatedAt: true,
      },
    });
  } catch (error) {
    const gap = schemaGap(error);
    if (!gap) throw error;
    return { rows: [], keyProblem: problem, loadError: gap };
  }

  const byKey = new Map(stored.map((row) => [row.key, row]));

  const rows = PROVIDERS.map<IntegrationRow>((provider) => {
    const row = byKey.get(provider.key);
    const config = asConfig(row?.config);

    let secrets: Record<string, string> = {};
    let secretsUnreadable: string | null = null;
    if (row?.secretsEncrypted && key) {
      try {
        secrets = decryptSecrets(row.secretsEncrypted, key);
      } catch (error) {
        // The key changed, or the blob was edited. Say so rather than
        // rendering an empty form that looks like nothing was ever saved.
        secretsUnreadable = safeErrorMessage(error);
      }
    }

    const present = new Set(Object.keys(secrets).filter((field) => secrets[field]));
    const status = (row?.status === "live" || row?.status === "error" ? row.status : "disabled") as
      | "live"
      | "disabled"
      | "error";

    return {
      key: provider.key,
      name: provider.name,
      blurb: provider.blurb,
      probeDescription: provider.probeDescription,
      envNames: provider.envNames,
      exists: Boolean(row),
      status,
      config,
      configFields: provider.configFields,
      secrets: provider.secretFields.map((field) => ({
        key: field.key,
        label: field.label,
        required: Boolean(field.required),
        help: field.help,
        hint: secretHint(secrets[field.key] ?? ""),
        present: present.has(field.key),
      })),
      gaps: missingRequired(provider, config, present),
      lastCheckAt: row?.lastCheckAt ?? null,
      lastCheckOk: row?.lastCheckOk ?? null,
      lastError: row?.lastError ?? null,
      rotatedAt: row?.rotatedAt ?? null,
      updatedAt: row?.updatedAt ?? null,
      secretsUnreadable,
    };
  });

  return { rows, keyProblem: problem, loadError: null };
}

/** The decrypted secret set for one provider. Never leaves this module. */
async function readSecrets(providerKey: string, key: Buffer): Promise<Record<string, string>> {
  const row = await prisma.integration.findUnique({
    where: { key: providerKey },
    select: { secretsEncrypted: true },
  });
  return decryptSecrets(row?.secretsEncrypted, key);
}

export type SaveInput = {
  key: string;
  config: Record<string, string>;
  /**
   * Only the fields the operator actually typed. A field left blank is left
   * ALONE, not cleared — the form never shows what is stored, so a blank box
   * means "I did not touch this", and treating it as "delete this" would wipe
   * a live payment secret every time somebody corrected a region.
   */
  secrets: Record<string, string>;
  /** Fields to deliberately clear. Explicit, because blank cannot mean it. */
  clear?: string[];
  reason: string;
  rotation?: boolean;
};

/**
 * Save configuration and secrets, with the audit row in the same transaction.
 *
 * The before/after recorded in the audit trail is the FIELD NAMES that changed
 * and nothing else. A diff of secret values in the audit log would put every
 * credential this feature was built to protect into a second table that more
 * people can read.
 */
export async function saveIntegration(input: SaveInput): Promise<{ message: string }> {
  const provider = assertProvider(input.key);
  const ctx = await requireConfirmed("integrations.manage", input.reason);
  const { key, problem } = keyOrProblem();
  if (!key) throw new IntegrationsError(problem);

  const allowedConfig = new Set(provider.configFields.map((field) => field.key));
  const allowedSecrets = new Set(provider.secretFields.map((field) => field.key));

  const config: Record<string, string> = {};
  for (const [field, value] of Object.entries(input.config)) {
    if (allowedConfig.has(field)) config[field] = value.trim();
  }

  const existing = await readSecrets(provider.key, key).catch(() => ({}) as Record<string, string>);
  const next: Record<string, string> = { ...existing };

  const changed: string[] = [];
  for (const [field, value] of Object.entries(input.secrets)) {
    if (!allowedSecrets.has(field)) continue;
    const trimmed = value.trim();
    if (!trimmed) continue; // blank means "not touched"
    if (next[field] === trimmed) continue;
    next[field] = trimmed;
    changed.push(field);
  }
  for (const field of input.clear ?? []) {
    if (!allowedSecrets.has(field) || !(field in next)) continue;
    delete next[field];
    changed.push(`${field} (cleared)`);
  }

  if (input.rotation && changed.length === 0) {
    throw new IntegrationsError(
      "Nothing was entered, so there is nothing to rotate. Paste the new credential into the field you are rotating.",
    );
  }

  const before = {
    config: asConfig((await currentConfig(provider.key)) ?? {}),
    secretFields: Object.keys(existing).sort(),
  };

  // Prisma's Bytes column wants a Uint8Array backed by a plain ArrayBuffer;
  // `Buffer.concat` hands back one typed as ArrayBufferLike, which includes
  // SharedArrayBuffer. One copy, and the types line up.
  const blob = new Uint8Array(encryptSecrets(next, key));
  const now = new Date();

  await mutateAs(ctx, {
    action: input.rotation ? "integration.rotate" : "integration.save",
    entityType: "Integration",
    entityId: provider.key,
    reason: input.reason,
    before,
    // Field NAMES only. Never a value — see the note above this function.
    after: { config, secretFields: Object.keys(next).sort() },
    metadata: { provider: provider.key, changedSecretFields: changed },
    run: async (tx) => {
      await tx.integration.upsert({
        where: { key: provider.key },
        create: {
          key: provider.key,
          name: provider.name,
          config: config as Prisma.InputJsonValue,
          secretsEncrypted: blob,
          updatedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          ...(input.rotation ? { rotatedAt: now } : {}),
        },
        update: {
          config: config as Prisma.InputJsonValue,
          secretsEncrypted: blob,
          updatedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          updatedAt: now,
          ...(input.rotation ? { rotatedAt: now } : {}),
        },
        select: { id: true },
      });
    },
  });

  const note = changed.length
    ? `${changed.length} ${changed.length === 1 ? "secret" : "secrets"} updated.`
    : "No secret was changed.";
  return {
    message: input.rotation
      ? `${provider.name} rotated. ${note} Run Test connection before you revoke the old credential.`
      : `${provider.name} saved. ${note}`,
  };
}

async function currentConfig(providerKey: string): Promise<Prisma.JsonValue | null> {
  const row = await prisma.integration.findUnique({
    where: { key: providerKey },
    select: { config: true },
  });
  return row?.config ?? null;
}

/** Live or disabled. Switching a provider off is consequential, so it needs a reason. */
export async function setIntegrationStatus(input: {
  key: string;
  status: "live" | "disabled";
  reason: string;
}): Promise<{ message: string }> {
  const provider = assertProvider(input.key);
  const ctx = await requireConfirmed("integrations.manage", input.reason);

  const before = await prisma.integration.findUnique({
    where: { key: provider.key },
    select: { status: true },
  });
  if (!before) {
    throw new IntegrationsError(`${provider.name} has not been set up yet, so there is nothing to switch.`);
  }

  await mutateAs(ctx, {
    action: "integration.status",
    entityType: "Integration",
    entityId: provider.key,
    reason: input.reason,
    before: { status: before.status },
    after: { status: input.status },
    run: async (tx) => {
      // Compare-and-swap in the `where`: two operators toggling at once cannot
      // both believe they made the change.
      const { count } = await tx.integration.updateMany({
        where: { key: provider.key, status: { not: input.status } },
        data: { status: input.status, updatedAt: new Date() },
      });
      if (count === 0) {
        throw new IntegrationsError(`${provider.name} is already ${input.status}.`);
      }
    },
  });

  return { message: `${provider.name} is now ${input.status}.` };
}

/**
 * Test connection: a real call to the provider.
 *
 * Writes the verdict onto the row and an event into the log, so "it worked
 * when I checked an hour ago" is a fact on the page rather than a memory.
 * Deliberately not reason-gated: this is a diagnostic that changes nothing
 * outside its own health columns, and demanding a written justification before
 * somebody may check whether Razorpay is up is how a check stops being run.
 */
export async function testIntegration(providerKey: string): Promise<ProbeResult> {
  const provider = assertProvider(providerKey);
  await requireCapability("integrations.manage");
  const { key, problem } = keyOrProblem();
  if (!key) return { ok: false, message: problem, ms: 0 };

  const row = await prisma.integration.findUnique({
    where: { key: provider.key },
    select: { config: true, secretsEncrypted: true },
  });
  if (!row) {
    return { ok: false, message: `${provider.name} has not been set up yet. Save its credentials first.`, ms: 0 };
  }

  let secrets: Record<string, string>;
  try {
    secrets = decryptSecrets(row.secretsEncrypted, key);
  } catch (error) {
    return { ok: false, message: safeErrorMessage(error), ms: 0 };
  }

  const config = asConfig(row.config);
  const gaps = missingRequired(provider, config, new Set(Object.keys(secrets).filter((f) => secrets[f])));
  if (gaps.length > 0) {
    return {
      ok: false,
      message: `Nothing was sent: ${gaps.join(", ")} ${gaps.length === 1 ? "is" : "are"} still empty.`,
      ms: 0,
    };
  }

  const result = await probeIntegration(provider.key, config, secrets);

  // Health columns only, and never inside `mutateAs`: a connection test is not
  // a change to the integration, and filling the audit trail with one row per
  // health check buries the rows that matter.
  await prisma.integration
    .update({
      where: { key: provider.key },
      data: {
        lastCheckAt: new Date(),
        lastCheckOk: result.ok,
        lastError: result.ok ? null : result.message,
      },
      select: { id: true },
    })
    .catch((error: unknown) => {
      if (!schemaGap(error)) throw error;
    });

  if (!result.ok) {
    /**
     * Demote a row to "error" — and ONLY a row that was "live".
     *
     * This used to set `status: "error"` on ANY failed test. A new row starts
     * "disabled", and the store serves every row that is not "disabled" — so
     * an operator who saved LiveKit keys with a typo and pressed Test
     * connection switched the broken keys ON. The Studio reads its credentials
     * from that row first, so every class join would fail from the next read.
     * A failed test must never be the thing that turns a credential on.
     *
     * The `where` is the guard, as with the promotion below: no read-then-write
     * that a concurrent change could slip between.
     */
    await prisma.integration
      .updateMany({ where: { key: provider.key, status: "live" }, data: { status: "error" } })
      .catch((error: unknown) => {
        if (!schemaGap(error)) throw error;
      });
  }

  if (result.ok) {
    /**
     * Promote a row out of "error" — and ONLY out of "error".
     *
     * The guard is the `where`, not an `if` around it, so this cannot read a
     * status and then write over a change somebody made in between. It matters
     * which way round: a row an operator deliberately switched off must stay
     * off, and a blanket `status: "live"` on a passing test would switch it
     * back on behind them the next time anyone pressed Test connection.
     */
    await prisma.integration
      .updateMany({ where: { key: provider.key, status: "error" }, data: { status: "live" } })
      .catch((error: unknown) => {
        if (!schemaGap(error)) throw error;
      });
  }

  await recordOutbound({
    source: provider.key,
    kind: "connection.test",
    ok: result.ok,
    message: result.message,
    ms: result.ms,
  });

  return result;
}

// ---------------------------------------------------------------------------
// The webhook inbox
// ---------------------------------------------------------------------------

export type DeliveryRow = {
  id: string;
  source: string;
  sourceName: string;
  direction: string;
  kind: string;
  status: string;
  error: string | null;
  signatureOk: boolean | null;
  dedupeKey: string | null;
  replayCount: number;
  lastReplayAt: Date | null;
  createdAt: Date;
  /** Why this row cannot be replayed, or null. Computed, never stored. */
  replayRefusal: string | null;
  bodyBytes: number;
};

/** The inbox is capped and SAYS it is capped. */
export const DELIVERY_PAGE_SIZE = 100;

export type DeliveryFilter = "all" | "failed" | "rejected" | "in" | "out";

/**
 * The inbox, optionally one provider's event log: `source` scopes the rows AND
 * the counts, so "Failure queue: 3" on Razorpay's log means Razorpay's three.
 */
export async function loadDeliveries(
  filter: DeliveryFilter = "all",
  source: IntegrationKey | null = null,
): Promise<{
  rows: DeliveryRow[];
  counts: { total: number; failed: number; rejected: number; inbound: number; replayed: number };
  capped: boolean;
  loadError: string | null;
}> {
  await requireCapability("integrations.manage");

  const scope: Prisma.IntegrationEventWhereInput = source ? { source } : {};
  const where: Prisma.IntegrationEventWhereInput = {
    ...scope,
    ...(filter === "failed"
      ? { status: "failed" }
      : filter === "rejected"
        ? { status: "rejected" }
        : filter === "in"
          ? { direction: "in" }
          : filter === "out"
            ? { direction: "out" }
            : {}),
  };

  try {
    const [rows, total, failed, rejected, inbound, replayed] = await Promise.all([
      prisma.integrationEvent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: DELIVERY_PAGE_SIZE,
        select: {
          id: true,
          source: true,
          direction: true,
          kind: true,
          status: true,
          error: true,
          signatureOk: true,
          dedupeKey: true,
          replayCount: true,
          lastReplayAt: true,
          createdAt: true,
          rawBody: true,
        },
      }),
      prisma.integrationEvent.count({ where }),
      prisma.integrationEvent.count({ where: { ...scope, status: "failed" } }),
      prisma.integrationEvent.count({ where: { ...scope, status: "rejected" } }),
      prisma.integrationEvent.count({ where: { ...scope, direction: "in" } }),
      prisma.integrationEvent.count({ where: { ...scope, replayCount: { gt: 0 } } }),
    ]);

    return {
      rows: rows.map((row) => ({
        id: row.id,
        source: row.source,
        sourceName: providerDef(row.source)?.name ?? row.source,
        direction: row.direction,
        kind: row.kind,
        status: row.status,
        error: row.error,
        signatureOk: row.signatureOk,
        dedupeKey: row.dedupeKey,
        replayCount: row.replayCount,
        lastReplayAt: row.lastReplayAt,
        createdAt: row.createdAt,
        replayRefusal: replayRefusal(row as StoredDelivery),
        // The body itself is NOT sent to the browser — only its size, so the
        // inbox can say a delivery was stored without putting a payload that
        // may contain a customer's details into a page.
        bodyBytes: row.rawBody?.length ?? 0,
      })),
      counts: { total, failed, rejected, inbound, replayed },
      capped: total > DELIVERY_PAGE_SIZE,
      loadError: null,
    };
  } catch (error) {
    const gap = schemaGap(error);
    if (!gap) throw error;
    return {
      rows: [],
      counts: { total: 0, failed: 0, rejected: 0, inbound: 0, replayed: 0 },
      capped: false,
      loadError: gap,
    };
  }
}

/**
 * Replay one stored delivery.
 *
 * Replay runs the handler's effect in process rather than re-POSTing at the
 * public route, because the signature is deliberately not kept: an HMAC header
 * is written to the inbox redacted, so there is nothing to re-present. That is
 * exactly why `replayRefusal` refuses anything whose recorded verdict is not a
 * clean pass — the stored verdict IS the authorisation, and a payload we never
 * trusted must never become one we run because somebody pressed a button.
 *
 * Idempotency: for Razorpay the effect is `syncPayment`, whose write is already
 * a compare-and-swap (`updateMany` on "not yet paid"), so the receipt, the chat
 * unlock and the ledger posting are all gated on that update having matched a
 * row. `razorpayReplayPlan` reads the payment first and refuses outright when
 * it is already settled, so the common case does not even reach the gateway.
 */
export async function replayDelivery(input: { id: string; reason: string }): Promise<{ message: string }> {
  const ctx = await requireConfirmed("integrations.manage", input.reason);

  const row = await prisma.integrationEvent.findUnique({
    where: { id: input.id },
    select: {
      id: true,
      source: true,
      direction: true,
      status: true,
      signatureOk: true,
      rawBody: true,
      replayCount: true,
      kind: true,
    },
  });
  if (!row) throw new IntegrationsError("That delivery is no longer in the inbox.");

  const refusal = replayRefusal(row as StoredDelivery);
  if (refusal) throw new IntegrationsError(refusal);

  const rawBody = row.rawBody ?? "";

  // Decide before acting, so the operator is told "this would change nothing"
  // instead of watching a button do nothing.
  if (row.source === "razorpay") {
    const orderId = razorpayOrderId(rawBody);
    const payment = orderId
      ? await prisma.payment.findUnique({
          where: { orderId },
          select: { status: true, gatewayPaymentId: true },
        })
      : null;
    const plan = razorpayReplayPlan(rawBody, payment);
    if (!plan.act) {
      await stampReplay(ctx, row.id, input.reason, { ok: true, message: plan.reason, ran: false });
      return { message: plan.reason };
    }
  }

  let outcome: { ok: boolean; message: string };
  try {
    outcome = await runReplay(row.source, rawBody);
  } catch (error) {
    outcome = { ok: false, message: safeErrorMessage(error) };
  }

  await stampReplay(ctx, row.id, input.reason, { ...outcome, ran: true });
  if (!outcome.ok) throw new IntegrationsError(outcome.message);
  return { message: outcome.message };
}

/** The replay counter and its audit row, written together. */
async function stampReplay(
  ctx: Awaited<ReturnType<typeof requireConfirmed>>,
  id: string,
  reason: string,
  outcome: { ok: boolean; message: string; ran: boolean },
): Promise<void> {
  await mutateAs(ctx, {
    action: "webhook.replay",
    entityType: "IntegrationEvent",
    entityId: id,
    reason,
    after: { ok: outcome.ok, ran: outcome.ran, message: outcome.message },
    run: async (tx) => {
      // The guard is the `where`, not an `if` above it: the cap is what stops
      // a wedged delivery being replayed forever, and two operators on the
      // same row must not both get through it.
      const { count } = await tx.integrationEvent.updateMany({
        where: { id, replayCount: { lt: MAX_REPLAYS } },
        data: {
          replayCount: { increment: 1 },
          lastReplayAt: new Date(),
          lastReplayById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          ...(outcome.ran ? { status: outcome.ok ? "received" : "failed" } : {}),
          ...(outcome.ran && !outcome.ok ? { error: outcome.message.slice(0, 1000) } : {}),
          ...(outcome.ran && outcome.ok ? { error: null } : {}),
        },
      });
      if (count === 0) {
        throw new IntegrationsError(
          `This delivery has already been replayed ${MAX_REPLAYS} times. The problem is not the delivery.`,
        );
      }
    },
  });
}

/**
 * Per-provider replay.
 *
 * Razorpay's live handler is three lines long and its whole effect is
 * `syncPayment(orderId)`, so calling that IS calling the handler — there is no
 * second copy of the logic to drift.
 *
 * SES's handler is not: suppression, engagement and the SNS envelope checks all
 * live inside the route. So its stored body goes back through that route's own
 * POST, which re-verifies the SNS signature from the envelope (SNS signs inside
 * the body, not in a header) and re-checks the topic ARN. Nothing is
 * duplicated, and a replay is held to exactly the same bar as a live delivery.
 */
async function runReplay(source: string, rawBody: string): Promise<{ ok: boolean; message: string }> {
  if (source === "razorpay") {
    const { syncPayment } = await import("@/lib/razorpay");
    const orderId = razorpayOrderId(rawBody);
    if (!orderId) return { ok: false, message: "This delivery names no order to re-read." };
    const payment = await syncPayment(orderId);
    return {
      ok: true,
      message: payment
        ? `Order ${orderId} was re-read from Razorpay and is now recorded as ${payment.status}.`
        : `Order ${orderId} was re-read from Razorpay, which had no record of it.`,
    };
  }

  if (source === "ses") {
    const { POST } = await import("@/app/api/webhooks/ses/route");
    const response = await POST(
      new Request("https://ibgram.com/api/webhooks/ses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawBody,
      }),
    );
    if (response.status === 403) {
      return {
        ok: false,
        message:
          "The SNS envelope no longer verifies — either SES_SNS_TOPIC_ARN has changed since this arrived, or the signing certificate has expired. Nothing was applied.",
      };
    }
    if (!response.ok) {
      return { ok: false, message: `The SES handler answered HTTP ${response.status}.` };
    }
    return { ok: true, message: "The SES notification was re-applied. Suppression writes are upserts, so nothing was duplicated." };
  }

  return {
    ok: false,
    message: `There is no replay defined for ${providerDef(source)?.name ?? source}. Only Razorpay and SES deliver webhooks to this system.`,
  };
}

function assertProvider(key: string): ProviderDef {
  if (!isIntegrationKey(key)) {
    throw new IntegrationsError(`"${key}" is not a provider this system knows about.`);
  }
  const provider = providerDef(key);
  if (!provider) throw new IntegrationsError(`"${key}" is not a provider this system knows about.`);
  return provider;
}
