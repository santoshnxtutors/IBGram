import "server-only";

import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { absoluteUrl } from "@/lib/seo/slug-utils";

import { longDate, RENEW_WARN_DAYS } from "./licence-mail";
import { PLANS, type PlanKey } from "./license-plans";

/**
 * The renewal sweep, run by the tick: the owner of a licence ending within
 * RENEW_WARN_DAYS gets one reminder, and one notice once it has ended. Like
 * the demo reminders, each is claimed by stamping the row first, so
 * overlapping ticks never send twice; a renewal clears both stamps.
 */

const BATCH = 100;

async function owners(ids: string[]) {
  return prisma.resLicense.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      plan: true,
      validUntil: true,
      owner: { select: { email: true, firstName: true } },
      product: { select: { title: true } },
      _count: { select: { members: { where: { status: "active" } } } },
    },
  });
}

/** The variables of the editable renewal templates (email centre), falling back to licence-mail.ts. */
const variables = (l: Awaited<ReturnType<typeof owners>>[number]) => ({
  name: l.owner.firstName ?? "",
  licence: l.product.title.split(":")[0],
  plan: PLANS[l.plan as PlanKey]?.name ?? "Team",
  until: longDate(l.validUntil),
  learners: String(l._count.members),
  ctaHref: absoluteUrl(`/licences/${l.id}/`),
});

export async function sweepLicenceRenewals(now: Date = new Date()) {
  const soon = new Date(now.getTime() + RENEW_WARN_DAYS * 86_400_000);
  const due = await prisma.resLicense.findMany({
    where: { status: "active", warnedAt: null, validUntil: { gt: now, lte: soon } },
    select: { id: true },
    take: BATCH,
  });
  const ended = await prisma.resLicense.findMany({
    where: { status: "active", endedNoticeAt: null, validUntil: { lte: now, gt: new Date(now.getTime() - 30 * 86_400_000) } },
    select: { id: true },
    take: BATCH,
  });

  let warned = 0;
  for (const l of await owners(due.map((x) => x.id))) {
    const claim = await prisma.resLicense.updateMany({ where: { id: l.id, warnedAt: null }, data: { warnedAt: now } });
    if (claim.count === 0) continue;
    const sent = await sendTemplatedEmail({ eventType: "resources.licence.renewal", templateKey: "resources.licence.renewal", to: l.owner.email, variables: variables(l) }).catch(() => null);
    if (sent?.ok) warned += 1;
  }

  let noticed = 0;
  for (const l of await owners(ended.map((x) => x.id))) {
    const claim = await prisma.resLicense.updateMany({ where: { id: l.id, endedNoticeAt: null }, data: { endedNoticeAt: now } });
    if (claim.count === 0) continue;
    const sent = await sendTemplatedEmail({ eventType: "resources.licence.ended", templateKey: "resources.licence.ended", to: l.owner.email, variables: variables(l) }).catch(() => null);
    if (sent?.ok) noticed += 1;
  }
  return { warned, noticed };
}
