import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, BookOpen, ShieldCheck } from "lucide-react";

import { LicenceManager } from "@/components/resources/LicenceManager";
import { RenewBox } from "@/components/resources/RenewBox";
import { LicenceShell } from "@/components/resources/LicenceShell";
import { Panel, button } from "@/components/resources/suite/parts";
import { getServerUser } from "@/lib/auth/server";
import { longDate, renewedUntil } from "@/lib/resources/licence-mail";
import { plansFor, PLANS, SWAPS_PER_SEAT } from "@/lib/resources/license-plans";
import { catalogueItem, productsBySlug } from "@/lib/resources/catalogue";
import { currencyOptions } from "@/lib/resources/pricing";
import { licenseLearners, renewalOf } from "@/lib/resources/licenses";
import { loginPath } from "@/lib/return-to";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Manage learners", robots: { index: false, follow: false } };

/** The request's clock, outside the component (render must stay pure). */
const clock = () => new Date();
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function LicencePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const query = await searchParams;
  const user = await getServerUser();
  if (!user) redirect(loginPath(`/licences/${id}/`));
  if (!/^[a-z0-9]{20,40}$/.test(id)) notFound();
  const licence = await licenseLearners(user.id, id);
  if (!licence) notFound();

  const plan = PLANS[licence.plan];
  const renewal = await renewalOf(user.id, licence.id);
  const product = (await catalogueItem(licence.product.slug)) ?? (await productsBySlug([licence.product.slug]).catch(() => []))[0];
  const limits = product ? plansFor(product.details.licence, { family: !!product.details.family }).find((p) => p.key === licence.plan) : null;
  const options = renewal && limits ? await currencyOptions().catch(() => []) : [];
  const now = clock();
  const daysLeft = Math.ceil((new Date(licence.validUntil).getTime() - now.getTime()) / 86_400_000);
  const ended = new Date(licence.validUntil) < new Date();
  const active = licence.learners.filter((l) => l.status === "active").length;

  return (
    <LicenceShell wide>
      <Link href="/licences/" className="inline-flex w-fit items-center gap-1.5 text-sm font-semibold text-[#1c47a8] hover:underline">
        <ArrowLeft aria-hidden className="size-4" /> All licences
      </Link>

      <section className="relative overflow-hidden rounded-2xl bg-[#0f2350] p-6 text-white sm:p-8">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9fb4dc]">{plan?.name ?? "Team"} licence</p>
        <h1 className="mt-1 text-[1.9rem] font-extrabold tracking-[-0.03em]">{licence.name}</h1>
        <p className="mt-1 text-[#c9d6ee]">{ended ? `Ended ${day(licence.validUntil)}. Renew to keep your learners' access.` : `Every learner's access runs until ${day(licence.validUntil)}.`}</p>
        <dl className="mt-6 grid max-w-xl grid-cols-3 gap-4">
          {[
            ["Logins", licence.capacity],
            ["Joined", active],
            ["Waiting", licence.learners.length - active],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl bg-white/[.07] px-4 py-3">
              <dt className="text-[12px] font-semibold text-[#9fb4dc]">{k}</dt>
              <dd className="text-[1.6rem] font-extrabold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {/* A Family Pass parent holds no login of their own: they follow their children here. */}
        {licence.plan !== "family" && (
          <Link href={`/licences/${licence.id}/course/`} className={`${button.primary} mt-6`}>
            <BookOpen aria-hidden className="size-4" /> Open the course as teacher
          </Link>
        )}
      </section>

      {licence.status === "suspended" && (
        <p role="alert" className="rounded-xl bg-[#fdecec] px-4 py-3 font-semibold text-[#a32020]">
          This licence is paused while we look into how it is being used, and learners cannot open the course. Contact us to sort it out.
        </p>
      )}
      {query.renewed === "1" && (
        <p role="status" className="rounded-xl bg-[#e8f5ee] px-4 py-3 font-semibold text-[#11663d]">
          Renewed. Every learner&rsquo;s access now runs until {longDate(new Date(licence.validUntil))}. A receipt is on its way to your email.
        </p>
      )}
      {renewal && limits && licence.status === "active" && options.length > 0 && (
        <RenewBox
          licenseId={licence.id}
          slug={licence.product.slug}
          plan={licence.plan}
          inUse={renewal.inUse}
          seats={licence.seats}
          min={limits.minSeats}
          max={limits.maxSeats}
          until={longDate(new Date(licence.validUntil))}
          daysLeft={daysLeft}
          newUntil={longDate(renewedUntil(new Date(licence.validUntil), renewal.accessDays, now))}
          options={options}
        />
      )}
      <LicenceManager licenseId={licence.id} seats={licence.capacity} learners={licence.learners} ended={ended || licence.status !== "active"} ownSeat={licence.plan === "group"} />

      <Panel className="flex items-start gap-3 p-5 text-[13px] text-[#41506b]">
        <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-[#1c47a8]" />
        <p>
          One login is one learner: each learner&rsquo;s name and code are watermarked on every page, and a join link works only for the email it was sent to.
          You can move logins to new learners up to {SWAPS_PER_SEAT} times per login each year, for leavers or a mistyped email. Levels are estimates from
          IBGram practice, not IB grades.
        </p>
      </Panel>
    </LicenceShell>
  );
}
