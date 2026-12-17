"use server";

import { revalidatePath } from "next/cache";

import { getServerUser } from "@/lib/auth/server";
import { inviteLearners, joinSeat, removeLearner, resendInvite, whatsAppInvite } from "@/lib/resources/licenses";
import { sendOrgCode, verifyOrgCode } from "@/lib/resources/orgs";
import { loginPath } from "@/lib/return-to";

/** Team licences: the owner seats and removes learners; a learner joins with their link. Every answer is { ok, … }, never a throw. */

const ID = /^[a-z0-9]{20,40}$/;

export async function inviteAction(licenseId: string, raw: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to add learners." };
  if (!ID.test(String(licenseId))) return { ok: false as const, error: "That licence was not found." };
  const emails = String(raw ?? "").split(/[\s,;]+/).filter(Boolean);
  const result = await inviteLearners(user.id, licenseId, emails).catch(() => ({ ok: false as const, error: "We could not add those learners. Try again." }));
  if (result.ok) revalidatePath(`/licences/${licenseId}/`);
  return result;
}

export async function removeAction(licenseId: string, seatId: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to change learners." };
  if (!ID.test(String(seatId))) return { ok: false as const, error: "That learner was not found." };
  const result = await removeLearner(user.id, seatId).catch(() => ({ ok: false as const, error: "We could not remove that learner. Try again." }));
  if (result.ok) revalidatePath(`/licences/${licenseId}/`);
  return result;
}

export async function joinAction(token: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, signIn: loginPath(`/join/${token}/`), error: "Sign in to join." };
  return joinSeat({ id: user.id, email: user.email }, String(token ?? "")).catch(() => ({
    ok: false as const,
    error: "We could not add you just now. Try again in a minute.",
  }));
}

export async function verifyOrgCodeAction(code: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to finish." };
  const result = await verifyOrgCode(user.id, String(code ?? "")).catch(() => ({ ok: false as const, error: "We could not check the code. Try again." }));
  if (result.ok) revalidatePath("/licences/apply/");
  return result;
}

export async function resendOrgCodeAction() {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to finish." };
  return sendOrgCode(user.id).catch(() => ({ ok: false as const, error: "We could not send the code. Try again." }));
}

export async function resendInviteAction(licenseId: string, seatId: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to change learners." };
  if (!ID.test(String(seatId))) return { ok: false as const, error: "That learner was not found." };
  const result = await resendInvite(user.id, seatId).catch(() => ({ ok: false as const, error: "We could not send it. Try again." }));
  revalidatePath(`/licences/${licenseId}/`);
  return result;
}

export async function whatsAppInviteAction(seatId: string) {
  const user = await getServerUser();
  if (!user || !ID.test(String(seatId))) return null;
  return whatsAppInvite(user.id, seatId).catch(() => null);
}
