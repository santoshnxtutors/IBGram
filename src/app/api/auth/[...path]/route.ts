import type { NextRequest } from "next/server";
import { proxyToBackend, SESSION_COOKIE } from "@/lib/backend-proxy";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path?: string[] }> };

// /api/auth/<x> -> BACKEND_URL/api/auth/<x> (login, register, Google OAuth, me, logout).
async function proxy(request: NextRequest, context: RouteContext): Promise<Response> {
  const path = (await context.params).path?.join("/") ?? "";

  // Every public page asks who is signed in, and most visitors have no session. The backend
  // would only say 401, after a second Node hop; the answer is the same from here.
  if (path === "me" && !request.cookies.has(SESSION_COOKIE)) {
    return Response.json(
      { success: false, data: null, error: { code: "AUTHENTICATION_REQUIRED", message: "Authentication required." }, requestId: "" },
      { status: 401, headers: { "cache-control": "private, no-store" } },
    );
  }

  return proxyToBackend(request, `auth/${path}`);
}

export const GET = proxy;
export const POST = proxy;
