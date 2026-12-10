import type { Metadata } from "next";
import Link from "next/link";
import { getPublishedJobs } from "@/lib/jobs";
import { APPLY_HREF } from "@/lib/jobs/apply-link";
import { JobsClient, type PublicJob } from "./JobsClient";
import { breadcrumbJsonLd } from "@/components/seo-city/Breadcrumb";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

const PAGE_URL = absoluteUrl("/jobs/");
const OG_IMAGE = absoluteUrl("/images/ib-gram-city-og.png");

/**
 * ISR, like /jobs/<slug>/. It was force-dynamic: a Job query on every view and
 * `private, no-store`, so no CDN could hold it. Nothing on it is per-visitor,
 * and the admin job routes revalidate /jobs/ on every edit; the hour only bounds
 * how long a role stays listed after its closesAt.
 */
export const revalidate = 3600;

// Without this the page inherited the homepage title and had no canonical.
export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "IB & IGCSE Tutor Jobs at IB Gram: Home & Online Roles" },
  description:
    "Open tutoring roles at IB Gram for IB and IGCSE tutors: home, online and hybrid teaching positions. See current openings and apply.",
  keywords: [
    "IB tutor jobs",
    "IGCSE tutor jobs",
    "IB teaching jobs",
    "IGCSE teaching jobs",
    "online tutor jobs",
    "home tutor jobs",
    "tutoring jobs",
    "IB Gram careers",
  ],
  alternates: { canonical: "/jobs" },
  openGraph: {
    type: "website",
    url: PAGE_URL,
    title: "Tutor Jobs & Careers at IB Gram",
    description: "Open IB and IGCSE tutoring roles: home, online and hybrid teaching positions.",
    siteName: "IB Gram",
    images: [{ url: OG_IMAGE, alt: "Careers at IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Tutor Jobs & Careers at IB Gram",
    description: "Open IB and IGCSE tutoring roles: home, online and hybrid teaching positions.",
    images: [OG_IMAGE],
  },
});

export default async function JobsPage() {
  // No catch: a database error must fail this render, so ISR keeps serving the
  // last good list instead of caching an error (it used to print the raw error).
  const jobs: PublicJob[] = (await getPublishedJobs()).map((job) => ({
    id: job.id,
    slug: job.slug,
    title: job.title,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    level: job.level,
    workMode: job.workMode,
    summary: job.summary,
    publishedAt: job.publishedAt?.toISOString() ?? job.createdAt.toISOString(),
  }));

  return (
    <div className="min-h-screen bg-background pb-32 text-foreground">
      {/* The hub lists the roles; each role's own page carries its JobPosting. */}
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              ...breadcrumbJsonLd([
                { name: "Home", url: absoluteUrl("/") },
                { name: "Jobs", url: PAGE_URL },
              ]),
              "@id": `${PAGE_URL}#breadcrumb`,
            },
            {
              "@type": "CollectionPage",
              "@id": `${PAGE_URL}#webpage`,
              url: PAGE_URL,
              name: "Careers at IB Gram",
              description: String(metadata.description),
              inLanguage: "en",
              breadcrumb: { "@id": `${PAGE_URL}#breadcrumb` },
              mainEntity: {
                "@type": "ItemList",
                itemListElement: jobs.map((job, index) => ({
                  "@type": "ListItem",
                  position: index + 1,
                  name: job.title,
                  url: absoluteUrl(`/jobs/${job.slug}/`),
                })),
              },
            },
          ],
        }}
      />
      {/* Just clears the fixed nav - the old h-32 left a dead screenful above the H1. */}
      <div className="h-20 md:h-24" />
      <div className="container mx-auto max-w-6xl px-4 md:px-6">
        <div className="mx-auto mb-12 max-w-3xl px-2 text-center md:mb-14">
          <h1 className="mb-6 text-4xl font-black leading-tight tracking-tight text-foreground md:text-6xl lg:text-7xl">
            Careers at <span className="text-gradient">IB Gram</span>
          </h1>
          <p className="text-lg font-medium leading-relaxed text-muted-foreground md:text-xl">
            Building thoughtful academic support for IB and IGCSE families. We&apos;re looking for thinkers,
            educators, and creators.
          </p>
          {/* One route in for every role: sign up, fill in your own profile, get matched. */}
          <p className="mt-6 text-sm font-semibold text-muted-foreground">
            Every role below is applied for the same way:{" "}
            <Link href={APPLY_HREF} className="font-black text-primary underline-offset-4 hover:underline">
              sign up as a tutor and fill in your profile
            </Link>
            . One profile is matched against this list and every role opened after it.
          </p>
        </div>

        <JobsClient jobs={jobs} />
      </div>
    </div>
  );
}
