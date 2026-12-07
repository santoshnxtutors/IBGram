/**
 * The data-retention policy: what may be removed, and after how long.
 *
 * Deliberately absent: AuditLog, RevealLog, ExportLog, DocumentView (the
 * trail), Payment/Refund/LedgerEntry (statutory money records), messages and
 * anything a person wrote. Nothing here runs on a clock: the owner page shows
 * counts (a dry run) and deletes one category at a time on an explicit,
 * reasoned, audited action.
 */
export const RETENTION_POLICY = [
  { key: "activityLog", label: "Console page views", keepDays: 180, detail: "ActivityLog rows: which admin page somebody opened." },
  { key: "loginAttempts", label: "Sign-in attempts", keepDays: 180, detail: "LoginAttempt rows used for rate limiting and lockouts." },
  { key: "automationRuns", label: "Automation run traces", keepDays: 180, detail: "AutomationRun rows: what a rule did or would have done." },
  { key: "accessLog", label: "Access log", keepDays: 730, detail: "AccessLog rows: sign-ins, lockouts, impersonation and thread reads. Kept two years as a security record." },
  { key: "expiredSessions", label: "Expired sign-in sessions", keepDays: 30, detail: "Session rows that expired more than 30 days ago. Nobody can be signed in by them." },
  { key: "expiredRefreshTokens", label: "Expired refresh tokens", keepDays: 30, detail: "RefreshToken rows that expired more than 30 days ago." },
  { key: "expiredResetTokens", label: "Expired password-reset links", keepDays: 7, detail: "PasswordResetToken rows past their expiry by a week." },
  { key: "staleExports", label: "Stale export requests", keepDays: 90, detail: "ExportRequest rows whose approval lapsed more than 90 days ago. The ExportLog trail is kept." },
] as const;

export type RetentionKey = (typeof RETENTION_POLICY)[number]["key"];

export function isRetentionKey(value: string): value is RetentionKey {
  return RETENTION_POLICY.some((rule) => rule.key === value);
}

/** Rows dated before this instant fall outside the policy. */
export function retentionCutoff(key: RetentionKey, now: Date): Date {
  const rule = RETENTION_POLICY.find((entry) => entry.key === key)!;
  return new Date(now.getTime() - rule.keepDays * 86_400_000);
}
