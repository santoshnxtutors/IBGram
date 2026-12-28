/**
 * Grant resource access + create account + send credentials email.
 *
 *   npx tsx --env-file=.env scripts/grant-resource-access.ts            # dry run
 *   npx tsx --env-file=.env scripts/grant-resource-access.ts --write    # apply
 */
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@ibgram/authentication";
import nodemailer from "nodemailer";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");

const EMAIL = "sharonkarketa@gmail.com";
const PASSWORD = "ibresource@2026";
const FIRST_NAME = "Sharon";
const LAST_NAME = "Karketa";

async function main() {
  // 1. Find the product
  const products = await prisma.resProduct.findMany({
    where: { status: "published", title: { contains: "DP Maths AA HL", mode: "insensitive" } },
    select: { id: true, slug: true, title: true, accessDays: true },
  });
  console.log("Products found:", products);
  if (products.length === 0) {
    const all = await prisma.resProduct.findMany({
      where: { status: "published" },
      select: { slug: true, title: true },
    });
    console.log("All published products:", JSON.stringify(all, null, 2));
    throw new Error("Could not find DP Maths AA HL product.");
  }
  const product = products[0];
  const scope = `product:${product.slug}`;
  console.log(`Using product: "${product.title}" (slug: ${product.slug}, scope: ${scope})`);

  // 2. Find or create user
  let user = await prisma.user.findFirst({
    where: { email: { equals: EMAIL, mode: "insensitive" }, deletedAt: null },
    select: { id: true, email: true, firstName: true },
  });

  if (user) {
    console.log(`User already exists: ${user.id} (${user.email})`);
  } else {
    console.log(`No account for ${EMAIL}, will create one.`);
    if (WRITE) {
      const passwordHash = await hashPassword(PASSWORD);
      const prefix = EMAIL.split("@")[0].replace(/[^a-z0-9]/gi, "").slice(0, 20).toLowerCase();
      const suffix = Math.random().toString(36).slice(2, 8);
      const username = `${prefix}_${suffix}`;
      user = await prisma.user.create({
        data: {
          email: EMAIL.toLowerCase(),
          username,
          passwordHash,
          firstName: FIRST_NAME,
          lastName: LAST_NAME,
          accountType: "student",
          status: "active",
        },
        select: { id: true, email: true, firstName: true },
      });
      console.log(`Created user: ${user.id}`);
    } else {
      console.log("[DRY RUN] Would create user");
    }
  }

  // 3. Grant access
  const days = product.accessDays || 365;
  const validUntil = new Date(Date.now() + days * 86_400_000);
  if (WRITE && user) {
    const existing = await prisma.resAccess.findFirst({
      where: { userId: user.id, scope, revokedAt: null, OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }] },
      select: { id: true, validUntil: true },
    });
    if (existing) {
      console.log(`Already has access until ${existing.validUntil?.toISOString() ?? "forever"}`);
    } else {
      const access = await prisma.resAccess.create({
        data: { userId: user.id, scope, validUntil, source: "admin", note: "Granted by admin script" },
        select: { id: true },
      });
      console.log(`Granted access: ${access.id}, valid until ${validUntil.toISOString()}`);
    }
  } else {
    console.log(`[DRY RUN] Would grant scope "${scope}" for ${days} days until ${validUntil.toISOString()}`);
  }

  // 4. Send credentials email
  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const smtpPort = Number(process.env.SMTP_PORT) || 587;

  if (!smtpHost || !smtpUser || !smtpPass) {
    console.warn("SMTP not configured in .env — skipping email send");
  } else if (WRITE) {
    const transport = nodemailer.createTransport({
      host: smtpHost, port: smtpPort, secure: false,
      auth: { user: smtpUser, pass: smtpPass },
    });

    const loginUrl = "https://www.ibgram.com/login";
    const resourceUrl = "https://www.ibgram.com/resources/";
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <tr><td style="background:#0f766e;padding:20px 28px;">
    <span style="color:#ffffff;font-size:18px;font-weight:700;letter-spacing:.3px;">IB Gram</span>
  </td></tr>
  <tr><td style="padding:28px;">
    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827;">Your IB Gram account &amp; resources are ready</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">Hi ${esc(FIRST_NAME)},</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">We've set up your student account on IB Gram and given you access to <strong>${esc(product.title)}</strong>.</p>
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;">
      <tr><td style="padding:16px 18px;">
        <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Your login details</p>
        <p style="margin:0 0 6px;font-size:15px;color:#111827;"><strong>Email:</strong> ${esc(EMAIL)}</p>
        <p style="margin:0;font-size:15px;color:#111827;"><strong>Password:</strong> <code style="background:#eef2f7;padding:2px 6px;border-radius:4px;">${esc(PASSWORD)}</code></p>
      </td></tr>
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0;"><tr><td style="background:#0f766e;border-radius:8px;">
      <a href="${loginUrl}" style="display:inline-block;padding:12px 22px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">Log in to your account</a>
    </td></tr></table>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">Once logged in, go to <a href="${resourceUrl}" style="color:#0f766e;">Resources</a> to start practising.</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">For your security, please change this password after your first login — you can do it from <strong>Settings</strong> in your dashboard.</p>
  </td></tr>
  <tr><td style="padding:18px 28px;background:#f9fafb;border-top:1px solid #e5e7eb;">
    <p style="margin:0;font-size:12px;line-height:1.6;color:#6b7280;">
      Questions? Reply to this email or write to <a href="mailto:hello@ibgram.com" style="color:#0f766e;">hello@ibgram.com</a>.<br>
      <a href="https://www.ibgram.com" style="color:#6b7280;">ibgram.com</a> &middot; IB &amp; IGCSE tutoring
    </p>
  </td></tr>
</table>
</td></tr></table></body></html>`;

    const text = [
      `Hi ${FIRST_NAME},`,
      "",
      `We've set up your student account on IB Gram and given you access to ${product.title}.`,
      "",
      `Email: ${EMAIL}`,
      `Password: ${PASSWORD}`,
      "",
      `Log in: ${loginUrl}`,
      `Resources: ${resourceUrl}`,
      "",
      "Please change this password after your first login from Settings in your dashboard.",
      "",
      "- IB Gram",
    ].join("\n");

    const info = await transport.sendMail({
      from: `"IB Gram" <hello@ibgram.com>`,
      to: EMAIL,
      subject: `Your IB Gram account & ${product.title} access`,
      html,
      text,
    });
    console.log(`Email sent: ${info.messageId}`);
  } else {
    console.log("[DRY RUN] Would send credentials + resource access email");
  }

  console.log("\nDone.");
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
