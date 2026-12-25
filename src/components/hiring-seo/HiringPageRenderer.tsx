import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  BookOpen,
  Briefcase,
  CheckCircle2,
  GraduationCap,
  HelpCircle,
  ListChecks,
  ShieldCheck,
  MapPin,
  Clock,
  Globe,
  Users,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import type { HiringPage, HiringSection, HiringTable } from "@/lib/hiring-seo/types";
import { isRoleOpen } from "@/lib/hiring-seo";

function Band({
  children,
  tone = "base",
  id,
}: {
  children: React.ReactNode;
  tone?: "base" | "raised" | "sunken";
  id?: string;
}) {
  const toneClass = tone === "raised" ? "bg-card" : tone === "sunken" ? "bg-muted/60" : "";
  return (
    <section id={id} className={`relative border-t border-border ${toneClass}`}>
      <div className="container relative z-10 mx-auto px-4 py-10 sm:py-12 md:px-6 md:py-16">{children}</div>
    </section>
  );
}

function SectionHead({
  title,
  lead,
  icon: Icon,
}: {
  title: string;
  lead?: string;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <header className="mb-6 sm:mb-8">
      <div className="mb-3 flex items-center gap-2.5 sm:mb-4">
        {Icon ? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
            <Icon className="size-4" />
          </span>
        ) : null}
        <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
      </div>
      {lead ? <p className="text-sm text-muted-foreground sm:text-base">{lead}</p> : null}
    </header>
  );
}

function DataTable({ table }: { table: HiringTable }) {
  return (
    <div className="my-6 -mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
      {table.caption ? <p className="bg-muted/40 px-4 py-2 text-sm font-medium">{table.caption}</p> : null}
      <table className="w-full min-w-[480px] text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            {table.columns.map((col) => (
              <th key={col} className="px-3 py-2 text-left font-medium sm:px-4 sm:py-2.5">{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className="border-b last:border-0">
              {row.map((cell, j) => (
                <td key={j} className="px-3 py-2 sm:px-4 sm:py-2.5">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ContentSection({ section, icon }: { section: HiringSection; icon?: React.ComponentType<{ className?: string }> }) {
  return (
    <Band>
      <SectionHead title={section.heading} icon={icon} />
      <div className="prose prose-slate max-w-none prose-p:text-[0.9375rem] prose-p:leading-relaxed sm:prose-p:text-base prose-li:text-[0.9375rem] sm:prose-li:text-base">
        {section.paragraphs.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
        {section.bullets ? (
          <ul className="space-y-1">
            {section.bullets.map((b, i) => (
              <li key={i} className="flex gap-2">
                <CheckCircle2 className="mt-1 size-4 shrink-0 text-primary" />
                <span>{b}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {section.table ? <DataTable table={section.table} /> : null}
      </div>
    </Band>
  );
}

function ApplyCard({ page, open }: { page: HiringPage; open: boolean }) {
  const applyUrl = `/join-as-tutor/?from=hiring&country=${page.countryCode ?? ""}&subject=${page.roleSlug ?? ""}`;
  return (
    <Band tone="raised" id="apply">
      <SectionHead title={open ? "Apply here" : "Join the waitlist"} icon={BadgeCheck} />
      <p className="mb-6 text-sm text-muted-foreground sm:text-base">Two ways to get started — pick the one that suits you.</p>
      <div className="grid gap-4 sm:gap-6 md:grid-cols-2">
        <div className="relative rounded-xl border-2 border-primary bg-background p-5 sm:p-6">
          <span className="absolute -top-3 left-4 rounded-full bg-primary px-3 py-0.5 text-xs font-bold text-primary-foreground">Option 1</span>
          <h3 className="mb-1 text-lg font-bold">Fill in the form, we build it for you</h3>
          <p className="mb-1 text-xs font-medium text-primary">About 3 minutes</p>
          <p className="mb-4 text-sm text-muted-foreground">Send your details and CV. Our team writes your profile and emails you the link within 48 hours.</p>
          <ul className="mb-5 space-y-1.5 text-sm">
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>Name, email, subjects and experience</span></li>
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>Upload your CV (optional)</span></li>
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>We build your profile for you</span></li>
          </ul>
          <Link href={applyUrl} className={buttonVariants({ size: "lg", className: "w-full text-base" })}>
            Fill in and send <ArrowRight className="ml-2 size-4" />
          </Link>
        </div>
        <div className="rounded-xl border bg-background p-5 sm:p-6">
          <span className="mb-2 inline-block rounded-full border px-3 py-0.5 text-xs font-bold text-muted-foreground">Option 2</span>
          <h3 className="mb-1 text-lg font-bold">Sign up and build your own profile</h3>
          <p className="mb-1 text-xs font-medium text-muted-foreground">About 5 minutes</p>
          <p className="mb-4 text-sm text-muted-foreground">Create a tutor account, set your subjects, rate and availability yourself, and edit it any time.</p>
          <ul className="mb-5 space-y-1.5 text-sm">
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>Create your account (Google or email)</span></li>
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>Build your profile yourself</span></li>
            <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" /><span>Edit it any time after publishing</span></li>
          </ul>
          <Link href="/join-as-tutor/" className={buttonVariants({ variant: "outline", size: "lg", className: "w-full text-base" })}>
            Sign up <ArrowRight className="ml-2 size-4" />
          </Link>
        </div>
      </div>
    </Band>
  );
}

export function HiringPageRenderer({ page }: { page: HiringPage }) {
  const { content } = page;
  const open = isRoleOpen(page.slug);
  const isLeaf = page.pageType === "leaf" || page.pageType === "india-leaf" || page.pageType === "city-leaf";
  const isHub = !isLeaf;

  return (
    <article>
      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-b from-primary/5 to-background pb-10 pt-16 sm:pb-12 sm:pt-20 md:pb-16 md:pt-28">
        <div className="container mx-auto px-4 md:px-6">
          <p className="mb-2 text-xs font-medium uppercase tracking-widest text-primary sm:mb-3 sm:text-sm">{content.heroEyebrow}</p>
          <h1 className="mb-3 text-2xl font-bold tracking-tight sm:mb-4 sm:text-3xl md:text-5xl">{page.h1}</h1>
          <p className="mb-5 max-w-2xl text-base text-muted-foreground sm:mb-6 sm:text-lg">{content.heroSubtitle}</p>
          <div className="mb-6 flex flex-wrap gap-2 sm:mb-8">
            {content.heroChips.map((chip) => (
              <span key={chip} className="inline-flex items-center rounded-full border bg-background px-2.5 py-0.5 text-xs font-medium sm:px-3 sm:py-1 sm:text-sm">
                {chip}
              </span>
            ))}
          </div>
          {isLeaf && open ? (
            <a href="#apply" className={buttonVariants({ size: "lg", className: "text-base" })}>
              Apply now <ArrowRight className="ml-2 size-4" />
            </a>
          ) : isLeaf && !open ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 sm:p-4">
              <p className="text-sm font-medium sm:text-base">We&apos;re not adding {page.roleName} tutors in {page.country} right now.</p>
              <p className="mt-1 text-xs sm:text-sm">Leave your details below and we&apos;ll contact you when we reopen.</p>
            </div>
          ) : null}
        </div>
      </section>

      {/* Short answer (AEO block) */}
      <Band tone="raised">
        <div className="prose prose-slate max-w-none">
          <p className="text-base leading-relaxed sm:text-lg">{content.shortAnswer}</p>
        </div>
      </Band>

      {/* Opening / role description */}
      <ContentSection section={content.opening} icon={Briefcase} />

      {/* Hours table */}
      {content.hoursTable ? (
        <Band tone="sunken">
          <SectionHead title="Teaching hours" icon={Clock} lead="Student demand windows in your local time" />
          <DataTable table={content.hoursTable} />
        </Band>
      ) : null}

      {/* Quality bar */}
      <ContentSection section={content.qualityBar} icon={ShieldCheck} />

      {/* Country block */}
      {content.countryBlock ? <ContentSection section={content.countryBlock} icon={MapPin} /> : null}

      {/* Curriculum bridge */}
      {content.curriculumBridge ? <ContentSection section={content.curriculumBridge} icon={BookOpen} /> : null}

      {/* Subject depth */}
      {content.subjectDepth ? <ContentSection section={content.subjectDepth} icon={GraduationCap} /> : null}

      {/* Selection steps */}
      {content.selectionSteps.length > 0 ? (
        <Band>
          <SectionHead title="How selection works" icon={ListChecks} />
          <ol className="space-y-3 sm:space-y-4">
            {content.selectionSteps.map((step, i) => (
              <li key={i} className="flex gap-3 sm:gap-4">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground sm:size-8 sm:text-sm">{i + 1}</span>
                <p className="pt-0.5 text-[0.9375rem] sm:pt-1 sm:text-base">{step}</p>
              </li>
            ))}
          </ol>
        </Band>
      ) : null}

      {/* Apply */}
      <ApplyCard page={page} open={open} />

      {/* FAQs */}
      {content.faqs.length > 0 ? (
        <Band>
          <SectionHead title="Frequently asked questions" icon={HelpCircle} />
          <dl className="divide-y divide-border">
            {content.faqs.map((faq, i) => (
              <div key={i} className="py-4 first:pt-0 last:pb-0 sm:py-5">
                <dt className="text-[0.9375rem] font-semibold sm:text-base">{faq.question}</dt>
                <dd className="mt-1.5 text-sm text-muted-foreground sm:mt-2 sm:text-[0.9375rem]">{faq.answer}</dd>
              </div>
            ))}
          </dl>
        </Band>
      ) : null}

      {/* Related links */}
      {(content.relatedRoles.length > 0 || content.relatedCountries.length > 0) ? (
        <Band tone="sunken">
          <SectionHead title="Related roles" icon={Globe} />
          <div className="grid gap-6 sm:grid-cols-2">
            {content.relatedRoles.length > 0 ? (
              <div>
                <h3 className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground sm:text-sm">More roles{page.country ? ` in ${page.country}` : ""}</h3>
                <ul className="space-y-1">
                  {content.relatedRoles.map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className="text-sm text-primary hover:underline sm:text-base">{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {content.relatedCountries.length > 0 ? (
              <div>
                <h3 className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground sm:text-sm">{page.roleName ?? "This role"} in other countries</h3>
                <ul className="space-y-1">
                  {content.relatedCountries.map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className="text-sm text-primary hover:underline sm:text-base">{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Band>
      ) : null}

      {/* Closing */}
      {content.closingBody ? (
        <Band>
          <div className="prose prose-slate mx-auto max-w-2xl text-center">
            <p className="text-base sm:text-lg">{content.closingBody}</p>
            {isLeaf && open ? (
              <a href="#apply" className={buttonVariants({ size: "lg", className: "mt-4 text-base" })}>
                Apply now <ArrowRight className="ml-2 size-4" />
              </a>
            ) : null}
          </div>
        </Band>
      ) : null}

      {/* Hub: list child pages */}
      {isHub ? (
        <Band>
          <SectionHead title="Open roles" icon={Users} />
          <div className="grid gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3">
            {content.relatedRoles.map((link) => (
              <Link key={link.href} href={link.href} className="flex items-center justify-between rounded-lg border p-3 text-sm transition-colors hover:bg-muted/50 sm:p-4 sm:text-base">
                <span className="font-medium text-primary">{link.label}</span>
                <ArrowRight className="ml-2 size-3.5 shrink-0 text-primary" />
              </Link>
            ))}
          </div>
        </Band>
      ) : null}

      {/* Sticky mobile apply bar for leaf pages */}
      {isLeaf && open ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur-sm sm:hidden">
          <a href="#apply" className={buttonVariants({ size: "lg", className: "w-full text-base" })}>
            Apply now <ArrowRight className="ml-2 size-4" />
          </a>
        </div>
      ) : null}
    </article>
  );
}
