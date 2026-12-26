import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, ArrowRight, CircleCheck, LockKeyhole } from "lucide-react";

import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import { NotMigrated, PageTitle, studentButton } from "@/components/student";
import { AskParentPay } from "@/components/resources/AskParentPay";
import { Bank } from "@/components/resources/Bank";
import { BuyCard } from "@/components/resources/BuyCard";
import { Paper } from "@/components/resources/Paper";
import { Planner, type PlannerState } from "@/components/resources/Planner";
import { Rich } from "@/components/resources/Rich";
import { Runner, type Sitting } from "@/components/resources/Runner";
import { Toolkit, type ToolkitContent, type ToolkitState } from "@/components/resources/Toolkit";
import { SuiteHub } from "@/components/resources/suite/SuiteHub";
import { TrialBar, TrialNoPrint } from "@/components/resources/TrialBar";
import { Watermark } from "@/components/resources/Watermark";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { accessTo } from "@/lib/resources/access";
import { watermarkOrg } from "@/lib/resources/licenses";
import { catalogueItem, listCatalogue, productsBySlug } from "@/lib/resources/catalogue";
import { ladderState } from "@/lib/resources/marking";
import { payLinksFor } from "@/lib/resources/pay-links";
import type { PlannerContent } from "@/lib/resources/planner";
import { currencyOptions, offeredPricesFor } from "@/lib/resources/pricing";
import { questionsOf, toView } from "@/lib/resources/questions";
import { renderRich } from "@/lib/resources/rich";
import { labelsFor } from "@/lib/resources/programme";
import { openSuite } from "@/lib/resources/suite";
import { suiteDashboard } from "@/lib/resources/suite-dashboard";
import { trialOf, trialSummary } from "@/lib/resources/trial-gate";
import { accessLine, accessSpan } from "@/lib/resources/offer";
import { offerFor } from "@/lib/resources/upgrade";
import { yearsLabel } from "@/lib/resources/suite-tree";
import { isDp, KIND_LABEL, type CatalogueItem } from "@/lib/resources/types";
import { loginPath } from "@/lib/return-to";

/**
 * One resource, inside the dashboard. Bought: the paper, the bank, the
 * toolkit or the planner, with the student's own history. Not bought: what
 * is inside and the Buy card, without leaving the dashboard.
 *
 * Access is checked here on every request and again by every action the page
 * calls; questions reach the browser without answers (`toView`).
 */

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const item = await catalogueItem(slug);
  return { title: item ? `${item.title.split(":")[0]} · Resources` : "Resources", robots: { index: false, follow: false } };
}

const until = (date: Date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function nameOf(user: { firstName?: string | null; lastName?: string | null }) {
  return [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || null;
}

export default async function ResourceWorkspace({ params, searchParams }: Props) {
  const { slug } = await params;
  const query = await searchParams;
  const user = await getServerUser();
  if (!user) redirect(loginPath(`/student/resources/${slug}/`));

  // Off the shelf (draft or retired) still opens for someone who paid; for anyone else it does not exist.
  const listed = await catalogueItem(slug);
  const item = listed ?? (await productsBySlug([slug]).catch(() => []))[0];
  if (!item) notFound();

  if (item.kind === "suite") {
    let open: Awaited<ReturnType<typeof openSuite>>;
    try {
      open = await openSuite(user.id, slug);
    } catch {
      return (
        <div className="flex flex-col gap-7">
          <PageTitle title={item.title} />
          <NotMigrated what="Resources" />
        </div>
      );
    }
    if (!open) notFound();
    if (!listed && open.years.length === 0) notFound();
    if (open.years.length > 0) {
      const dash = await suiteDashboard(user.id, open);
      // Only a trial: its counter, and no printing. A counter that cannot be read shows nothing; the limits still hold.
      const trial = await trialOf(user, open).catch(() => null);
      const usage = trial ? await trialSummary(user.id, trial).catch(() => null) : null;
      return (
        <div className="@container flex flex-col gap-4">
          <header className="flex flex-wrap items-center gap-x-4 gap-y-2 [html[data-ibg-focus]_&]:hidden">
            <div className="min-w-0 basis-full sm:basis-auto flex-1">
              <Link href="/student/resources/" className="inline-flex items-center gap-1 text-[13px] font-semibold hover:underline" style={{ color: "var(--ac-ink-3)" }}>
                <ArrowLeft aria-hidden className="size-3.5" />
                My resources
              </Link>
              <h1 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight sm:text-[1.75rem]" style={{ color: "var(--ac-ink)" }}>
                {item.title.split(":")[0]}
              </h1>
            </div>
            <span className="rounded-full px-3 py-1 text-[13px] font-semibold" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
              {yearsLabel(open.years)} · {open.until ? `Yours until ${until(open.until)}` : "Yours, no end date"}
            </span>
          </header>
          {query.welcome === "1" && (
            <div role="status" className="flex items-start gap-3 rounded-[var(--ac-radius)] px-4 py-3.5" style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}>
              <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0" />
              <p className="font-semibold">Payment received, and it is yours. A receipt is on its way to your email.</p>
            </div>
          )}
          {trial && usage && <TrialBar summary={usage} href={trial.href} paper3={open.extended && isDp(open.pool.programme)} />}
          {trial && <TrialNoPrint />}
          <SuiteHub slug={slug} title={item.title} dash={dash} examPath={`/exam/${slug}`} />
          <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
            Original questions written for IBGram. IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization.
          </p>
          <Watermark userId={user.id} name={nameOf(user)} org={await watermarkOrg(user.id, slug)} />
        </div>
      );
    }
  }

  let grant: Awaited<ReturnType<typeof accessTo>>;
  try {
    grant = await accessTo(user.id, item);
  } catch {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title={item.title} />
        <NotMigrated what="Resources" />
      </div>
    );
  }
  if (!listed && !grant) notFound();

  const short = item.title.split(":")[0];
  const edition = `${KIND_LABEL[item.kind]}${item.code ? ` · ${item.code}` : ""}`;
  const back = (
    <Link href="/student/resources/" {...studentButton("ghost")}>
      <ArrowLeft aria-hidden className="size-4" />
      My resources
    </Link>
  );

  if (!grant) return <Locked item={item} short={short} edition={edition} back={back} user={user} />;

  const licensee = nameOf(user);
  const welcome = query.welcome === "1";

  return (
    <div className="@container flex flex-col gap-6 sm:gap-7">
      <PageTitle
        eyebrow={edition}
        title={short}
        lede={grant.until ? `Yours until ${until(grant.until)}.` : "Yours, with no end date."}
        actions={back}
      />
      {welcome && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-[var(--ac-radius)] px-4 py-3.5"
          style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
        >
          <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0" />
          <p className="font-semibold">
            Payment received, and it is yours. A receipt is on its way to your email. Start whenever you are ready.
          </p>
        </div>
      )}
      <Workspace item={item} userId={user.id} short={short} edition={edition} licensee={licensee} />
    </div>
  );
}

async function Workspace({
  item,
  userId,
  short,
  edition,
  licensee,
}: {
  item: CatalogueItem;
  userId: string;
  short: string;
  edition: string;
  licensee: string | null;
}) {
  const details = item.details;

  if (item.kind === "mock" || item.kind === "practice") {
    const [questions, attempts] = await Promise.all([
      questionsOf(item.id, { mode: "paper" }),
      prisma.resAttempt.findMany({
        where: { userId, productId: item.id, kind: "paper" },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, score: true, max: true, startedAt: true, createdAt: true },
      }),
    ]);
    const views = questions.map(toView);
    const history: Sitting[] = attempts.map((a) => ({
      id: a.id,
      at: a.createdAt.toISOString(),
      score: a.score,
      max: a.max,
      minutes: a.startedAt ? Math.max(1, Math.round((a.createdAt.getTime() - a.startedAt.getTime()) / 60_000)) : null,
    }));
    return (
      <Runner
        slug={item.slug}
        title={short}
        edition={edition}
        licensee={licensee}
        minutes={details.minutes ?? null}
        marks={views.reduce((sum, q) => sum + q.marks, 0)}
        calculator={details.calculator ?? null}
        sections={(details.sections ?? []).length > 1 ? (details.sections ?? []) : []}
        questions={views}
        history={history}
        startIn={item.kind === "mock" ? "timed" : "practice"}
      />
    );
  }

  if (item.kind === "bank") {
    const [ladder, mastery, puzzles, rungAttempts] = await Promise.all([
      questionsOf(item.id, { mode: "ladder" }),
      questionsOf(item.id, { mode: "mastery" }),
      questionsOf(item.id, { mode: "puzzle" }),
      prisma.resAttempt.findMany({
        where: { userId, productId: item.id, kind: "rung" },
        select: { rung: true, score: true, max: true },
      }),
    ]);
    const ids = [...ladder, ...mastery, ...puzzles].map((q) => q.id);
    const rows = await prisma.resMark.findMany({
      where: { userId, questionId: { in: ids } },
      select: { questionId: true, best: true, max: true },
    });
    return (
      <Bank
        slug={item.slug}
        title={short}
        licensee={licensee}
        areas={details.areas ?? []}
        ladder={ladder.map(toView)}
        mastery={mastery.map(toView)}
        puzzles={puzzles.map(toView)}
        rungs={ladderState(rungAttempts)}
        marks={Object.fromEntries(rows.map((r) => [r.questionId, { best: r.best, max: r.max }]))}
        programme={item.programme}
      />
    );
  }

  if (item.kind === "toolkit" || item.kind === "planner") {
    const [product, progress] = await Promise.all([
      prisma.resProduct.findUnique({ where: { id: item.id }, select: { content: true } }),
      prisma.resProgress.findUnique({ where: { userId_productId: { userId, productId: item.id } }, select: { state: true } }),
    ]);
    const content = product?.content;
    if (!content || typeof content !== "object") {
      return <p className="st-card px-5 py-6">This resource is being updated. Check back shortly.</p>;
    }
    const state = (progress?.state && typeof progress.state === "object" ? progress.state : {}) as Record<string, unknown>;
    return item.kind === "toolkit" ? (
      <Toolkit slug={item.slug} title={short} licensee={licensee} content={content as unknown as ToolkitContent} saved={state as ToolkitState} />
    ) : (
      <Planner slug={item.slug} title={short} licensee={licensee} content={content as unknown as PlannerContent} saved={state as PlannerState} />
    );
  }

  // The pass opens everything, a bundle what it includes: list them, each one a click away.
  const includes = item.kind === "bundle" ? (details.includes ?? []) : null;
  const everything = (await listCatalogue()).filter((other) => (includes ? includes.includes(other.slug) : other.kind !== "pass" && other.kind !== "bundle"));
  return (
    <ul className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
      {everything.map((other) => (
        <li key={other.id} className="min-w-0">
          <Link href={`/student/resources/${other.slug}/`} className="st-card st-card-link flex h-full flex-col gap-2 p-5">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--ac-ink-3)" }}>
              {KIND_LABEL[other.kind]} · {other.programme}
            </span>
            <span className="font-bold leading-snug" style={{ color: "var(--ac-ink)" }}>
              {other.title.split(":")[0]}
            </span>
            <span className="line-clamp-2 text-sm" style={{ color: "var(--ac-ink-2)" }}>
              {other.summary}
            </span>
            <span className="mt-auto inline-flex items-center gap-1.5 pt-2 text-sm font-bold" style={{ color: "var(--ac-navy-500)" }}>
              Open <ArrowRight aria-hidden className="size-4" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

async function Locked({
  item,
  short,
  edition,
  back,
  user,
}: {
  item: CatalogueItem;
  short: string;
  edition: string;
  back: React.ReactNode;
  user: { id: string; email: string; firstName?: string | null; accountType?: string | null };
}) {
  // Tutors buy for themselves or a class; pay links are a student's way to have a parent pay.
  const askParent = user.accountType !== "tutor";
  // Holding Standard maths or DP SL? The upgrade is priced as the difference, ending when what they hold does.
  // The Buy card itself shows every credit line (an upgrade, a paid trial) from the server.
  const upgrade = (await offerFor(user.id, item).catch(() => null))?.upgrade ?? null;
  const [prices, options, payLinks] = await Promise.all([
    offeredPricesFor([item]),
    currencyOptions(),
    askParent ? payLinksFor(user, item.slug).catch(() => []) : Promise.resolve([]),
  ]);
  const details = item.details;
  // "Extended" and "Standard" for MYP maths; "HL" and "SL" for DP.
  const tiers = labelsFor(item.programme).tiers;
  const facts = [
    details.minutes ? { k: "Time", v: `${details.minutes} min` } : null,
    details.marks ? { k: "Marks", v: String(details.marks) } : null,
    item.questionCount ? { k: "Questions", v: String(item.questionCount) } : null,
    details.calculator !== undefined ? { k: "Calculator", v: details.calculator ? "Allowed" : "Not allowed" } : null,
    { k: "Access", v: accessSpan(item).replace(/^until /, "Until ") },
  ].filter((f): f is { k: string; v: string } => Boolean(f));

  return (
    <div className="@container flex flex-col gap-6 sm:gap-7">
      <PageTitle eyebrow={edition} title={short} lede={item.summary} actions={back} />
      <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Paper title={short} subtitle={`${edition} · Preview`}>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 @xl:grid-cols-5">
            {facts.map((f) => (
              <div key={f.k} className="min-w-0">
                <dt className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
                  {f.k}
                </dt>
                <dd className="font-bold" style={{ color: "var(--ac-ink)" }}>
                  {f.v}
                </dd>
              </div>
            ))}
          </dl>
          {details.outline?.length ? (
            <div className="mt-6">
              <h2 className="font-bold" style={{ color: "var(--ac-ink)" }}>
                What is inside
              </h2>
              <ul className="mt-2 grid gap-x-6 gap-y-1.5 text-[15px] @2xl:grid-cols-2" style={{ color: "var(--ac-ink-2)" }}>
                {details.outline.map((line) => (
                  <li key={line} className="flex gap-2">
                    <span aria-hidden className="mt-2.5 size-1.5 shrink-0 rounded-full" style={{ background: "var(--rs-orange)" }} />
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {details.teaser && (
            <div className="mt-6 border-t pt-5" style={{ borderColor: "var(--ac-line)" }}>
              <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
                Question 1
              </p>
              <Rich html={renderRich(details.teaser)} className="mt-2 text-[15px]" />
              <div aria-hidden className="rs-ruled mt-3 h-20" />
            </div>
          )}
          <p
            className="mt-6 flex items-center gap-2 rounded-[var(--ac-radius-sm)] px-4 py-3 text-sm font-semibold"
            style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
          >
            <LockKeyhole aria-hidden className="size-4 shrink-0" />
            The rest opens the moment you buy, here in your dashboard.
          </p>
        </Paper>
        <div className="@4xl:sticky @4xl:top-4">
          {upgrade && (
            <p
              role="note"
              className="mb-3 rounded-[var(--ac-radius)] px-4 py-3 text-[14px] font-semibold"
              style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
            >
              Upgrade price: you hold {upgrade.fromTitle}, so you pay only the difference. {tiers.extended} then runs
              {upgrade.until ? ` until ${until(upgrade.until)}` : " with no end date"}, the same as your {tiers.standard} access.
            </p>
          )}
          {item.details.family ? (
            // The Family Pass is bought by a parent for two children, on its own page.
            <Link href={`/resources/${item.slug}/`} {...studentButton("primary")}>
              See the Family Pass
            </Link>
          ) : (
            <BuyCard
              slug={item.slug}
              askParent={askParent ? "#ask-parent" : undefined}
              access={accessLine(item)}
              prices={prices[item.slug] ?? {}}
              options={options}
            />
          )}
          <Link href={`/resources/${item.slug}/`} {...studentButton("quiet", "mt-3")}>
            Full details and FAQs
          </Link>
        </div>
      </div>
      {askParent && !item.details.family && <AskParentPay slug={item.slug} course={short} initial={payLinks} />}
    </div>
  );
}
