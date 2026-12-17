import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { getSafeReturnTo } from "@/lib/return-to";
import { PASS_COOKIE, PASS_TTL_S, passSignature } from "@/proxy";

/**
 * The form on the proxy's "Quick check" page posts here. A Turnstile token that
 * Cloudflare confirms earns a signed `ibg_pass` cookie (bound to this browser's
 * user agent), and the visitor goes back where they were. Anything else goes
 * back too, without the cookie, and meets the check again.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const back = getSafeReturnTo(String(form?.get("returnTo") ?? "")) ?? "/";
  // Relative Location: correct behind nginx, where request.url names the app port.
  const response = new NextResponse(null, { status: 303, headers: { Location: back, "Cache-Control": "no-store" } });

  const token = String(form?.get("cf-turnstile-response") ?? "");
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!token || !secret || token.length > 2048) return response;

  const verdict = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token, remoteip: clientIp(request.headers) }),
    signal: AbortSignal.timeout(5000),
  })
    .then((r) => r.json() as Promise<{ success?: boolean }>)
    .catch(() => null);
  if (!verdict?.success) return response;

  const exp = Math.floor(Date.now() / 1000) + PASS_TTL_S;
  const sig = await passSignature(exp, request.headers.get("user-agent")?.trim() ?? "");
  if (sig) {
    response.cookies.set(PASS_COOKIE, `${exp}.${sig}`, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: PASS_TTL_S,
    });
  }
  return response;
}
