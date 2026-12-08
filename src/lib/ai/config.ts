/**
 * Where the AI settings actually come from.
 *
 * This exists because they disagreed. `.env` carried `AI_MODEL=gpt-4o-mini`
 * and `OPENAI_MODEL_FAST=gpt-4o-mini`, while the only code that calls OpenAI
 * read `process.env.OPENAI_MODEL` — which was never set — and fell back to a
 * hardcoded `"gpt-5.2"`. So the configured model was ignored and every request
 * would have been rejected for naming a model that does not exist, with an
 * error about the model rather than about the configuration that chose it.
 *
 * One resolver, so adding a variable to `.env` has an effect, and so the
 * answer to "which model is this actually using?" is readable in one place
 * instead of inferred from a `||` chain at a call site. `aiSettings()` puts the
 * integrations hub's `llm` row in front of all of it.
 *
 * The fallback is a real, current, inexpensive model. A fallback that names
 * something non-existent turns a missing setting into a confusing API error;
 * one that names something real turns it into a working call the operator can
 * then tune.
 */

import { storedFields } from "@/lib/integrations/runtime";

/** Resolution order, most specific first. */
const MODEL_VARS = ["OPENAI_MODEL", "AI_MODEL", "OPENAI_MODEL_FAST"] as const;

/** A real model, deliberately a cheap one — see the note above. */
export const DEFAULT_MODEL = "gpt-4o-mini";

export function aiModel(): string {
  for (const name of MODEL_VARS) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return DEFAULT_MODEL;
}

/**
 * The API key, or null.
 *
 * Returned rather than read inline so no caller is tempted to log it. Nothing
 * in this module ever prints, returns a prefix of, or includes the key in an
 * error message — a key in a log line is a leaked key.
 */
export function aiKey(): string | null {
  const key = process.env.OPENAI_API_KEY?.trim();
  return key ? key : null;
}

/** Which provider the keys belong to. Only `openai` is wired up today. */
export function aiProvider(): string {
  return process.env.GENAI_PROVIDER?.trim().toLowerCase() || "openai";
}

/**
 * Whether an AI call may be attempted at all.
 *
 * Both halves matter: a key for a provider this build cannot talk to is not
 * usable, and a provider with no key is not either.
 */
export function aiEnabled(): boolean {
  return aiKey() !== null && aiProvider() === "openai";
}

/**
 * The `AI_REPLY_ENABLED` flag.
 *
 * Separate from `aiEnabled()` on purpose: the key being present says the
 * platform CAN call the model, this says a particular feature SHOULD. Turning
 * drafted replies off must not also disable SEO page generation.
 *
 * Defaults to false. An AI feature that switches itself on because a key
 * appeared is a feature nobody chose to enable.
 */
export function aiReplyEnabled(): boolean {
  return (process.env.AI_REPLY_ENABLED ?? "").trim().toLowerCase() === "true";
}

export type AiSettings = { provider: string; model: string; key: string | null; enabled: boolean };

/**
 * What an AI call should use: the integrations hub's `llm` row when it holds a
 * key, else `.env` through the readers above.
 *
 * The key and its provider come from one place — a hub key sent with `.env`'s
 * provider choice is a key for one vendor sent to another. The model is a
 * choice rather than a credential, so a row that names none keeps the `.env`
 * resolution order. The synchronous readers above stay `.env`-only, for the
 * scripts and summaries that run without a database.
 */
export async function aiSettings(): Promise<AiSettings> {
  const row = await storedFields("llm", ["apiKey"]);
  const provider = row ? (row.provider || "openai").toLowerCase() : aiProvider();
  const key = row ? row.apiKey : aiKey();
  return { provider, model: row?.model || aiModel(), key, enabled: key !== null && provider === "openai" };
}

/** What is configured, with the key reduced to a yes/no. Safe to log. */
export function aiConfigSummary(): {
  provider: string;
  model: string;
  keyPresent: boolean;
  replyEnabled: boolean;
} {
  return {
    provider: aiProvider(),
    model: aiModel(),
    keyPresent: aiKey() !== null,
    replyEnabled: aiReplyEnabled(),
  };
}
