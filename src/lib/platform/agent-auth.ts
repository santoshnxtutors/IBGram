/**
 * The typed face of the platform agent's access policy.
 *
 * The policy itself lives in `agent-policy.mjs` because the agent on the VPS
 * runs under bare `node` with no build step and imports that file directly.
 * This module adds the types the admin console and the tests want, over the
 * exact bytes production enforces - re-exported rather than restated, so there
 * is no second copy of a security decision to drift out of agreement.
 *
 * Read `agent-policy.mjs` for why the two refusals are the shape they are.
 */
import {
  AGENT_MIN_SECRET_LENGTH as MIN_SECRET_LENGTH,
  AGENT_READ_METHODS as READ_METHODS,
  AGENT_READ_OPS as READ_OPS,
  AGENT_SECRET_HEADER as SECRET_HEADER,
  authorizeAgentRequest as authorize,
  constantTimeEqual as timingSafeStringEqual,
  isAgentReadOp as isReadOp,
} from "./agent-policy.mjs";

export const AGENT_SECRET_HEADER: string = SECRET_HEADER;
export const AGENT_MIN_SECRET_LENGTH: number = MIN_SECRET_LENGTH;
export const AGENT_READ_METHODS: readonly string[] = READ_METHODS;

/** Every operation the agent will perform. All of them read. */
export const AGENT_READ_OPS = READ_OPS as readonly AgentReadOp[];

export type AgentReadOp = "health" | "processes" | "app-log" | "nginx-access" | "nginx-error" | "tls" | "disk";

export type AgentAuthInput = {
  method?: string | null;
  op?: string | null;
  /** What the caller presented, typically the `x-ibgram-agent-secret` header. */
  secret?: string | null;
  /** What the agent was started with. Absent or short means "not configured". */
  expectedSecret?: string | null;
};

export type AgentAuthDecision =
  | { ok: true; op: AgentReadOp; method: string }
  | {
      ok: false;
      status: number;
      reason: "agent-not-configured" | "bad-secret" | "not-read-only" | "unknown-op";
      detail: string;
    };

/**
 * Allow or refuse one agent request.
 *
 * Refuses, in order: an agent with no usable secret, a wrong secret, any
 * method that is not GET or HEAD, and any operation outside the read list.
 * Holding the secret never buys a write.
 */
export function authorizeAgentRequest(input: AgentAuthInput): AgentAuthDecision {
  return authorize(input) as AgentAuthDecision;
}

export function isAgentReadOp(value: unknown): value is AgentReadOp {
  return isReadOp(value);
}

/** Length-independent string comparison, exported for the tests that prove it. */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeStringEqual(a, b);
}
