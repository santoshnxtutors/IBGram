import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  BookOpen,
  Briefcase,
  CheckCircle2,
  Coins,
  GraduationCap,
  HelpCircle,
  ListChecks,
  ShieldCheck,
  MapPin,
  Clock,
  Globe,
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
      <div className="container relative z-10 mx-auto px-4 py-12 md:px-6 md:py-16">{children}</div>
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
    <header className="mb-8">
      <div className="mb-4 flex items-center gap-2.5">
        {Icon ? (
          <span className="flex size-8 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
            <Icon className="size-4" />
          </span>
        ) : null}
        <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
      </div>
      {lead ? <p className="text-muted-foreground">{lead}</p> : null}
    </header>
  );
}

function DataTable({ table }: { table: HiringTable }) {
  return (
    <div className="my-6 overflow-x-auto rounded-lg border">
      {table.caption ? <p className="bg-muted/40 px-4 py-2 text-sm font-medium">{table.caption}</p> : null}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            {table.columns.map((col) => (
              <th key={col} className="px-4 py-2.5 text-left font-medium">{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className="border-b last:border-0">
              {row.map((cell, j) => (
                <td key={j} className="px-4 py-2.5">{cell}</td>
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
      <div className="prose prose-slate max-w-none">
        {section.paragraphs.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
        {section.bullets ? (
          <ul>
            {section.bullets.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        ) : null}
        {section.table ? <DataTable table={section.table} /> : null}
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
      <section className="relative overflow-hidden bg-gradient-to-b from-primary/5 to-background pb-12 pt-20 md:pb-16 md:pt-28">
        <div className="container mx-auto px-4 md:px-6">
          <p className="mb-3 text-sm font-medium uppercase tracking-widest text-primary">{content.heroEyebrow}</p>
          <h1 className="mb-4 text-3xl font-bold tracking-tight md:text-5xl">{page.h1}</h1>
          <p className="mb-6 max-w-2xl text-lg text-muted-foreground">{content.heroSubtitle}</p>
          <div className="mb-8 flex flex-wrap gap-2">
            {content.heroChips.map((chip) => (
              <span key={chip} className="inline-flex items-center rounded-full border bg-background px-3 py-1 text-sm font-medium">
                {chip}
              </span>
            ))}
          </div>
          {isLeaf && open ? (
            <a href="#apply" className={buttonVariants({ size: "lg" })}>
              Apply now <ArrowRight className="ml-2 size-4" />
            </a>
          ) : isLeaf && !open ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900">
              <p className="font-medium">We&apos;re not adding {page.roleName} tutors in {page.country} right now.</p>
              <p className="mt-1 text-sm">Leave your details below and we&apos;ll contact you when we reopen.</p>
            </div>
          ) : null}
        </div>
      </section>

      {/* Short answer (AEO block) */}
      <Band tone="raised">
        <div className="prose prose-slate max-w-none">
          <p className="text-lg leading-relaxed">{content.shortAnswer}</p>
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
          <ol className="space-y-4">
            {content.selectionSteps.map((step, i) => (
              <li key={i} className="flex gap-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{i + 1}</span>
                <p className="pt-1">{step}</p>
              </li>
            ))}
          </ol>
        </Band>
      ) : null}

      {/* Apply */}
      <Band tone="raised" id="apply">
        <SectionHead title={open ? "Apply here" : "Join the waitlist"} icon={BadgeCheck} />
        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-xl border bg-background p-6">
            <h3 className="mb-2 text-lg font-semibold">Fill in and send</h3>
            <p className="mb-4 text-sm text-muted-foreground">Takes about 3 minutes. We&apos;ll review your application and get back to you within 48 hours.</p>
            <Link href={`/join-as-tutor/?from=hiring&country=${page.countryCode ?? ""}&subject=${page.roleSlug ?? ""}`} className={buttonVariants({ size: "lg", className: "w-full" })}>
              Apply now <ArrowRight className="ml-2 size-4" />
            </Link>
          </div>
          <div className="rounded-xl border bg-background p-6">
            <h3 className="mb-2 text-lg font-semibold">Create your profile</h3>
            <p className="mb-4 text-sm text-muted-foreground">Sign up and build your tutor profile. Set your subjects, rate and availability.</p>
            <Link href="/join-as-tutor/" className={buttonVariants({ variant: "outline", size: "lg", className: "w-full" })}>
              Sign up <ArrowRight className="ml-2 size-4" />
            </Link>
          </div>
        </div>
      </Band>

      {/* FAQs */}
      {content.faqs.length > 0 ? (
        <Band>
          <SectionHead title="Frequently asked questions" icon={HelpCircle} />
          <dl className="space-y-6">
            {content.faqs.map((faq, i) => (
              <div key={i}>
                <dt className="font-semibold">{faq.question}</dt>
                <dd className="mt-2 text-muted-foreground">{faq.answer}</dd>
              </div>
            ))}
          </dl>
        </Band>
      ) : null}

      {/* Related links */}
      {(content.relatedRoles.length > 0 || content.relatedCountries.length > 0) ? (
        <Band tone="sunken">
          <SectionHead title="Related roles" icon={Globe} />
          <div className="grid gap-6 md:grid-cols-2">
            {content.relatedRoles.length > 0 ? (
              <div>
                <h3 className="mb-3 text-sm font-medium uppercase tracking-wider text-muted-foreground">More roles{page.country ? ` in ${page.country}` : ""}</h3>
                <ul className="space-y-1">
                  {content.relatedRoles.map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className="text-primary hover:underline">{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {content.relatedCountries.length > 0 ? (
              <div>
                <h3 className="mb-3 text-sm font-medium uppercase tracking-wider text-muted-foreground">{page.roleName ?? "This role"} in other countries</h3>
                <ul className="space-y-1">
                  {content.relatedCountries.map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className="text-primary hover:underline">{link.label}</Link>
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
          <div className="prose prose-slate max-w-none text-center">
            <p>{content.closingBody}</p>
            {isLeaf && open ? (
              <a href="#apply" className={buttonVariants({ size: "lg", className: "mt-4" })}>
                Apply now <ArrowRight className="ml-2 size-4" />
              </a>
            ) : null}
          </div>
        </Band>
      ) : null}

      {/* Hub: list child pages */}
      {isHub ? (
        <Band>
          <SectionHead title="Open roles" icon={Briefcase} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {content.relatedRoles.map((link) => (
              <Link key={link.href} href={link.href} className="rounded-lg border p-4 transition-colors hover:bg-muted/50">
                <span className="font-medium text-primary">{link.label}</span>
                <ArrowRight className="ml-1 inline size-3.5 text-primary" />
              </Link>
            ))}
          </div>
        </Band>
      ) : null}
    </article>
  );
}
