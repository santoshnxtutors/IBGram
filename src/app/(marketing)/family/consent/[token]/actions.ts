"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { clientIp } from "@/lib/client-ip";
import { confirmGuardianConsent } from "@/lib/student/guardian-consent";

/**
 * The guardian's one press. A POST because every mail scanner fetches the GET
 * before a human clicks; the page only reads. Lands back on the page, which
 * then reads "confirmed" — so a refresh or a second press is harmless.
 */
export async function confirmGuardianConsentAction(form: FormData): Promise<void> {
  const token = String(form.get("token") ?? "").trim().slice(0, 100);
  const head = await headers();
  const ip = clientIp(head);
  await confirmGuardianConsent(token, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: head.get("user-agent")?.slice(0, 400) || null,
  });
  redirect(`/family/consent/${encodeURIComponent(token)}/`);
}
