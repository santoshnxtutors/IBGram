"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { sharedLimit } from "@/lib/rate-limit-shared";
import { hashPassword } from "../../_lib/password";
import { signInTokenHash } from "./token";

export type SetPasswordState = { ok: boolean; message: string } | null;

/**
 * Public by design: whoever holds the emailed link is who it was sent to, and
 * the token is the whole gate. The per-IP limit bounds the scrypt work a
 * stranger can make the server do; guessing a 256-bit token is not on offer.
 */
const tooMany = sharedLimit("set-password", 10, 15 * 60_000);

const INVALID = "This link has expired or was already used. Ask an admin to send you a new one.";

const schema = z
  .object({
    token: z
      .string({ message: "This link is incomplete. Open it again from the email." })
      .min(20, "This link is incomplete. Open it again from the email.")
      .max(200, "This link is not valid."),
    password: z
      .string({ message: "Choose a password." })
      .min(12, "Use at least 12 characters.")
      .max(200, "Use at most 200 characters."),
    confirm: z.string({ message: "Type the password again." }),
  })
  .refine((value) => value.password === value.confirm, { message: "The two passwords do not match." });

export async function setStaffPasswordAction(_previous: SetPasswordState, form: FormData): Promise<SetPasswordState> {
  const head = await headers();
  const ip = clientIp(head);
  if (await tooMany(ip)) return { ok: false, message: "Too many attempts. Wait 15 minutes, then try again." };

  const parsed = schema.safeParse({ token: form.get("token"), password: form.get("password"), confirm: form.get("confirm") });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the form and try again." };

  const now = new Date();
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: signInTokenHash(parsed.data.token) },
    select: {
      id: true,
      userId: true,
      usedAt: true,
      expiresAt: true,
      user: { select: { deletedAt: true, staffMember: { select: { id: true, status: true } } } },
    },
  });
  const staffId = record?.user.staffMember?.status === "active" ? record.user.staffMember.id : null;
  if (!record || !staffId || record.usedAt || record.expiresAt <= now || record.user.deletedAt) {
    return { ok: false, message: INVALID };
  }

  // Hashed before the transaction: scrypt is slow on purpose, and a pooled
  // connection should not wait on it.
  const passwordHash = hashPassword(parsed.data.password);
  const done = await prisma.$transaction(async (tx) => {
    // The claim is the guard: of two submissions of one link, only one gets past it.
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return false;

    await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    // A new password ends every session, as the public reset does.
    await tx.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.auditLog.create({
      data: {
        actorId: record.userId,
        action: "staff.password.set",
        entityType: "StaffMember",
        entityId: staffId,
        metadata: { via: "sign-in link", tokenId: record.id },
        ipAddress: ip,
        userAgent: head.get("user-agent")?.slice(0, 500) ?? null,
      },
    });
    return true;
  });

  return done ? { ok: true, message: "Your password is set. Sign in with it now." } : { ok: false, message: INVALID };
}
