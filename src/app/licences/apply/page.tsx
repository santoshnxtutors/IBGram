import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, BadgeCheck, Clock3, ShieldCheck } from "lucide-react";

import { LicenceShell } from "@/components/resources/LicenceShell";
import { OrgApplyForm } from "@/components/resources/OrgApplyForm";
import { Panel, button } from "@/components/resources/suite/parts";
import { getServerUser } from "@/lib/auth/server";
import { orgOf } from "@/lib/resources/orgs";
import { loginPath } from "@/lib/return-to";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "School or institute check", robots: { index: false, follow: false } };

/**
 * The School plan's proof, in one place: the application, the code sent to
 * the official address, and where the review stands.
 */
export default async function ApplyPage() {
  const user = await getServerUser();
  if (!user) redirect(loginPath("/licences/apply/"));
  const org = await orgOf(user.id);

  return (
    <LicenceShell>
      <Link href="/licences/" className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-[#1c47a8] hover:underline">
        <ArrowLeft aria-hidden className="size-4" /> Team licences
      </Link>
      <div>
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5b6b86]">School plan</p>
        <h1 className="mt-1 text-[2rem] font-extrabold tracking-[-0.03em]">Confirm your school or institute</h1>
        <p className="mt-1 max-w-2xl text-[15px] text-[#41506b]">
          The School plan has our lowest price per learner, so we check each organisation once. You need the organisation&rsquo;s own email address and one document.
          Students do not need this: friends studying together can buy a Study group straight away.
        </p>
      </div>

      {org?.status === "approved" ? (
        <Panel className="flex items-start gap-4 p-6">
          <BadgeCheck aria-hidden className="mt-0.5 size-7 shrink-0 text-[#11663d]" />
          <div>
            <h2 className="text-lg font-extrabold">{org.name} is approved</h2>
            <p className="mt-1 text-[#41506b]">You can buy School and Tutor plans on any resource page. To change these details, contact us.</p>
            <Link href="/resources/" className={`${button.glass} mt-4`}>
              Choose a resource
            </Link>
          </div>
        </Panel>
      ) : org?.status === "pending" ? (
        <Panel className="flex items-start gap-4 p-6">
          <Clock3 aria-hidden className="mt-0.5 size-7 shrink-0 text-[#b5520a]" />
          <div>
            <h2 className="text-lg font-extrabold">We are checking {org.name}</h2>
            <p className="mt-1 text-[#41506b]">
              Your official email is confirmed and your document is with our team. This usually takes one working day; we will email {org.officialEmail} when it is done.
            </p>
          </div>
        </Panel>
      ) : org?.status === "suspended" ? (
        <Panel className="p-6">
          <h2 className="text-lg font-extrabold">Team plans are paused on this account</h2>
          <p className="mt-1 text-[#41506b]">Contact us and we will look into it.</p>
        </Panel>
      ) : (
        <OrgApplyForm
          initial={org}
          verifying={org?.status === "draft" && !org.emailVerified}
          rejected={org?.status === "rejected" ? (org.reviewNote ?? "Your application was not approved.") : null}
        />
      )}

      <Panel className="flex items-start gap-3 p-5 text-[13px] text-[#41506b]">
        <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-[#1c47a8]" />
        <p>
          Your document is stored privately and seen only by the IB Gram team who check it. We use these details only to confirm the organisation and to invoice it.
        </p>
      </Panel>
    </LicenceShell>
  );
}
