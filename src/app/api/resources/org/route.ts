import type { NextRequest } from "next/server";

import { getServerUser } from "@/lib/auth/server";
import { PROOF_MAX_BYTES } from "@/lib/resources/org-rules";
import { saveOrg } from "@/lib/resources/orgs";

/**
 * POST a school's or institute's application with its proof document. A route
 * rather than a server action because a scan can pass the actions' 1 MB body
 * limit. So it checks what an action would check for itself: a signed-in
 * user, and a request from our own pages (a form on another site must not be
 * able to file an application in a signed-in visitor's name).
 */

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return json({ ok: false, error: "Send the form from the IB Gram page." }, 403);
  const user = await getServerUser();
  if (!user) return json({ ok: false, error: "Sign in again to send the application." }, 401);
  if (Number(request.headers.get("content-length") ?? 0) > PROOF_MAX_BYTES + 64 * 1024) {
    return json({ ok: false, error: "The document is over 5 MB. Send a smaller scan or PDF." }, 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: "We could not read the form. Try again." }, 400);
  }
  const text = (key: string) => {
    const v = form.get(key);
    return typeof v === "string" ? v.slice(0, 300) : "";
  };
  const students = text("students").replace(/\D/g, "");
  const proof = form.get("proof");
  const result = await saveOrg(
    user,
    {
      kind: text("kind"),
      name: text("name"),
      country: text("country"),
      city: text("city"),
      website: text("website") || null,
      officialEmail: text("officialEmail"),
      role: text("role"),
      students: students ? Number(students) : null,
    },
    proof instanceof File ? proof : null,
  ).catch((error) => {
    console.error("[resources] org application failed", error);
    return { ok: false as const, error: "We could not save the application. Try again in a minute." };
  });
  return json(result, result.ok ? 200 : 400);
}
