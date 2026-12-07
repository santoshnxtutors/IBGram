/**
 * The client's address, for per-IP limits and security emails.
 *
 * nginx sets X-Real-IP and APPENDS the address it saw to X-Forwarded-For, so
 * the first X-Forwarded-For entry is whatever the client sent: change it and
 * every per-IP limit starts again. Prefer X-Real-IP, else the last entry.
 */
export function clientIp(headers: { get(name: string): string | null }): string {
  return headers.get("x-real-ip")?.trim() || headers.get("x-forwarded-for")?.split(",").pop()?.trim() || "unknown";
}
