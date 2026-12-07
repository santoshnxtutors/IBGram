/**
 * The platform agent's access policy. One copy, two consumers.
 *
 * This is plain ESM with no dependencies, deliberately: `scripts/platform/agent.mjs`
 * runs on the VPS under bare `node` with no build step and no node_modules, and it
 * imports this file directly. `src/lib/platform/agent-auth.ts` re-exports it with
 * types for the admin console and the tests. So the policy the tests exercise is
 * the policy the production box enforces - there is no second copy to drift.
 *
 * Two refusals, both structural rather than conventional:
 *
 *   1. **No secret, no answer.** An agent started without a configured secret
 *      serves nothing at all. "Open while unconfigured" is how a localhost-only
 *      service becomes a remote shell the first time a proxy rule is widened.
 *   2. **No non-read operation exists.** Not "writes are blocked" - there is no
 *      write op in the allow-list to ask for, and anything but GET/HEAD is
 *      refused before the op is even looked at. This runs on the box that serves
 *      production; it has to be read-only by construction.
 *
 * Refusals answer 404, matching the console's rule that denial must not confirm
 * what exists. The one exception is 405 for a non-read method, which discloses
 * nothing - the agent having no write surface is the point, not a secret.
 */

/** The header the console sends the shared secret in. */
export const AGENT_SECRET_HEADER = "x-ibgram-agent-secret";

/**
 * Every operation the agent will ever perform. All of them read.
 *
 * Adding to this list is the only way to widen the agent, which makes widening
 * it a visible, reviewable edit rather than an accident of routing.
 */
export const AGENT_READ_OPS = Object.freeze([
  "health",
  "processes",
  "app-log",
  "nginx-access",
  "nginx-error",
  "tls",
  "disk",
]);

/** Methods that cannot change anything. Everything else is refused. */
export const AGENT_READ_METHODS = Object.freeze(["GET", "HEAD"]);

/**
 * A secret shorter than this is treated as not configured.
 *
 * A 6-character shared secret on a service that reads production logs is worse
 * than none, because it looks like protection. The agent refuses to start with
 * one, and this function refuses to honour one.
 */
export const AGENT_MIN_SECRET_LENGTH = 24;

/**
 * Length-independent comparison.
 *
 * Hand-written rather than `crypto.timingSafeEqual` so this file keeps zero
 * imports and runs identically in the agent, in Next's server bundle and in a
 * jsdom test. The length difference is folded into the accumulator instead of
 * returning early, so a wrong-length guess costs the same as a wrong-byte one.
 */
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * @param {{ method?: unknown, op?: unknown, secret?: unknown, expectedSecret?: unknown }} input
 * @returns {{ ok: true, op: string, method: string } | { ok: false, status: number, reason: string, detail: string }}
 */
export function authorizeAgentRequest(input) {
  const given = input && typeof input === "object" ? input : {};
  const expected = typeof given.expectedSecret === "string" ? given.expectedSecret.trim() : "";

  if (expected.length < AGENT_MIN_SECRET_LENGTH) {
    return {
      ok: false,
      status: 404,
      reason: "agent-not-configured",
      detail: `The agent has no usable shared secret. Set PLATFORM_AGENT_SECRET to at least ${AGENT_MIN_SECRET_LENGTH} characters.`,
    };
  }

  const secret = typeof given.secret === "string" ? given.secret.trim() : "";
  if (!constantTimeEqual(secret, expected)) {
    return { ok: false, status: 404, reason: "bad-secret", detail: "Not found." };
  }

  // Checked after the secret but before the op, and never skipped: holding the
  // secret does not buy a write, because the agent has no write to sell.
  const method = typeof given.method === "string" ? given.method.toUpperCase().trim() : "";
  if (!AGENT_READ_METHODS.includes(method)) {
    return {
      ok: false,
      status: 405,
      reason: "not-read-only",
      detail: "The platform agent is read-only. Only GET and HEAD are served.",
    };
  }

  const op = typeof given.op === "string" ? given.op.trim() : "";
  if (!AGENT_READ_OPS.includes(op)) {
    return { ok: false, status: 404, reason: "unknown-op", detail: "Not found." };
  }

  return { ok: true, op, method };
}

/** @param {unknown} value */
export function isAgentReadOp(value) {
  return typeof value === "string" && AGENT_READ_OPS.includes(value);
}
