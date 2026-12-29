import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Building2, CircleCheck, GraduationCap, House, Users } from "lucide-react";

import { LicenceShell } from "@/components/resources/LicenceShell";
import { Bar, Panel, button } from "@/components/resources/suite/parts";
import { getServerUser } from "@/lib/auth/server";
import { PLANS, type PlanKey } from "@/lib/resources/license-plans";
import { licensesOwnedBy } from "@/lib/resources/licenses";
import { loginPath } from "@/lib/return-to";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team licences", robots: { index: false, follow: false } };

const ICON: Record<PlanKey, typeof Users> = { group: Users, tutor: GraduationCap, school: Building2, family: House };
const clock = () => new Date();
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function LicencesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getServerUser();
  if (!user) redirect(loginPath("/licences/"));
  const query = await searchParams;
  const licences = await licensesOwnedBy(user.id);

  return (
    <LicenceShell>
      <div>
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5b6b86]">Families, groups, tutors and schools</p>
        <h1 className="mt-1 text-[2rem] font-extrabold tracking-[-0.03em]">Team licences</h1>
        <p className="mt-1 max-w-2xl text-[15px] text-[#41506b]">
          Add learners by email and send each one their private join link. You see everyone&rsquo;s progress; each learner sees only their own.
        </p>
      </div>

      {query.welcome === "1" && (
        <div role="status" className="flex items-start gap-3 rounded-xl bg-[#e8f5ee] px-4 py-3.5 text-[#11663d]">
          <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0" />
          <p className="font-semibold">Payment received. Open your licence below and add your learners. A receipt is on its way to your email.</p>
        </div>
      )}

      {licences.length === 0 ? (
        <Panel className="p-8 text-center">
          <h2 className="text-lg font-extrabold">You have no team licences yet</h2>
          <p className="mx-auto mt-1 max-w-md text-[#41506b]">
            On any resource page, choose <b>Several logins, one payment</b> to buy for a study group, your students or a class.
          </p>
          <Link href="/resources/" className={`${button.glass} mt-5`}>
            Browse resources <ArrowRight aria-hidden className="size-4" />
          </Link>
        </Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {licences.map((l) => {
            const Icon = ICON[l.plan] ?? Users;
            const left = Math.ceil((new Date(l.validUntil).getTime() - clock().getTime()) / 86_400_000);
            const ended = left < 0;
            return (
              <Link key={l.id} href={`/licences/${l.id}/`} className="group">
                <Panel as="article" className="h-full p-5 transition-shadow group-hover:shadow-[0_12px_30px_-18px_rgba(15,35,80,.45)]">
                  <div className="flex items-start justify-between gap-3">
                    <span className="grid size-10 place-items-center rounded-xl bg-[#edf2fb] text-[#1c47a8]">
                      <Icon aria-hidden className="size-5" />
                    </span>
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${ended || l.status === "suspended" ? "bg-[#fdecec] text-[#a32020]" : left <= 30 ? "bg-[#fbf0e6] text-[#b5520a]" : "bg-[#e8f5ee] text-[#11663d]"}`}>
                      {l.status === "suspended" ? "Paused" : ended ? "Ended · renew" : left <= 30 ? `${left} days left · renew` : `Until ${day(l.validUntil)}`}
                    </span>
                  </div>
                  <h2 className="mt-3 text-[1.1rem] font-extrabold tracking-[-0.02em]">{l.name}</h2>
                  <p className="text-[13px] font-semibold text-[#5b6b86]">{PLANS[l.plan]?.name ?? "Team"} licence</p>
                  <div className="mt-4">
                    <div className="mb-1.5 flex justify-between text-[13px] font-semibold">
                      <span>Logins used</span>
                      <span className="tabular-nums">
                        {l.used} of {l.capacity}
                      </span>
                    </div>
                    <Bar value={l.capacity ? l.used / l.capacity : 0} label={`${l.used} of ${l.capacity} logins used`} />
                  </div>
                  <p className="mt-4 inline-flex items-center gap-1 text-[14px] font-bold text-[#1c47a8]">
                    Manage learners <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
                  </p>
                </Panel>
              </Link>
            );
          })}
        </div>
      )}
    </LicenceShell>
  );
}
