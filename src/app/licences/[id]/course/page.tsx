import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { LicenceShell } from "@/components/resources/LicenceShell";
import { SuiteHub } from "@/components/resources/suite/SuiteHub";
import { Watermark } from "@/components/resources/Watermark";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { openSuite } from "@/lib/resources/suite";
import { suiteDashboard } from "@/lib/resources/suite-dashboard";
import { loginPath } from "@/lib/return-to";

/**
 * The course itself, for the licence owner. A tutor or school account cannot
 * open the student dashboard, so the teacher works through the same hub here,
 * with their own progress and watermark. Access is the owner's own grant from
 * the order, checked by every action the hub calls.
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Course · Team licence", robots: { index: false, follow: false } };

export default async function LicenceCourse({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getServerUser();
  if (!user) redirect(loginPath(`/licences/${id}/course/`));
  if (!/^[a-z0-9]{20,40}$/.test(id)) notFound();

  const licence = await prisma.resLicense.findFirst({ where: { id, ownerId: user.id }, select: { id: true, name: true, product: { select: { slug: true, kind: true, title: true } } } });
  if (!licence) notFound();
  const { slug, kind, title } = licence.product;
  // Single resources (papers, banks) open in the student workspace, which their buyers already use.
  if (kind !== "suite") redirect(`/student/resources/${slug}/`);

  const open = await openSuite(user.id, slug);
  if (!open || open.years.length === 0) redirect(`/licences/${id}/`);
  const dash = await suiteDashboard(user.id, open);
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || null;

  return (
    <LicenceShell wide>
      <Link href={`/licences/${id}/`} className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-[#1c47a8] hover:underline">
        <ArrowLeft aria-hidden className="size-4" /> Back to learners
      </Link>
      <div className="@container flex flex-col gap-6">
        <SuiteHub slug={slug} title={title} dash={dash} examPath={`/exam/${slug}`} />
      </div>
      <p className="text-xs text-[#5b6b86]">Original questions written for IBGram. IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization.</p>
      <Watermark userId={user.id} name={name} org={licence.name} />
    </LicenceShell>
  );
}
