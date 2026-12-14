/**
 * MYP subject tutor pages served at /programmes/myp/<slug>/.
 *
 * Picked from Search Console demand, not from the MYP subject-group list: on 14 Dec 2026
 * "myp <subject> tutor" queries drew 3,827 impressions in 90 days and 2 clicks, all of it
 * landing on the generic /programmes/myp/ at position ~12. Maths 942, English 590,
 * Economics 354, online 302, Geography 148, then the sciences. Add a subject here only
 * when it has its own search demand.
 */
export interface MypSubjectCatalogEntry {
  slug: string;
  /** Full display name, used in headings and the on-page directory. */
  label: string;
  /** Compact name for chips, breadcrumbs and anchor text; must appear in the title and H1. */
  shortLabel: string;
  /** Matched case-insensitively against a tutor's subject and tags. Empty = any IB tutor. */
  tutorTags: string[];
  /** The Search Console queries this page exists to answer. */
  queries: string[];
}

export const mypSubjectCatalog: MypSubjectCatalogEntry[] = [
  {
    slug: "maths-tutor",
    label: "MYP Mathematics (Standard and Extended)",
    shortLabel: "Maths",
    tutorTags: ["Mathematics", "Maths", "Math"],
    queries: ["myp math tutor", "myp maths tutor", "myp mathematics tutor", "ib myp maths tuition", "ib myp maths home tutor"],
  },
  {
    slug: "english-tutor",
    label: "MYP English Language and Literature",
    shortLabel: "English",
    tutorTags: ["English"],
    queries: ["myp english tutor", "myp english tutor dubai", "ib myp english tuition"],
  },
  {
    slug: "economics-tutor",
    label: "MYP Economics (Individuals and Societies)",
    shortLabel: "Economics",
    tutorTags: ["Economics"],
    queries: ["myp economics tutor"],
  },
  {
    slug: "geography-tutor",
    label: "MYP Geography (Individuals and Societies)",
    shortLabel: "Geography",
    tutorTags: ["Geography"],
    queries: ["myp geography tutor"],
  },
  {
    slug: "sciences-tutor",
    label: "MYP Integrated Sciences",
    shortLabel: "Sciences",
    tutorTags: ["Science", "Sciences", "Physics", "Chemistry", "Biology"],
    queries: ["myp science tutor", "myp sciences tutoring dubai"],
  },
  {
    slug: "biology-tutor",
    label: "MYP Biology",
    shortLabel: "Biology",
    tutorTags: ["Biology"],
    queries: ["myp biology tutor"],
  },
  {
    slug: "chemistry-tutor",
    label: "MYP Chemistry",
    shortLabel: "Chemistry",
    tutorTags: ["Chemistry"],
    queries: ["myp chemistry tutor", "myp chemistry tutor hk"],
  },
  {
    slug: "physics-tutor",
    label: "MYP Physics",
    shortLabel: "Physics",
    tutorTags: ["Physics"],
    queries: ["myp physics tutor", "myp physics tutor hk"],
  },
  {
    slug: "online-tutor",
    label: "Online MYP Tutoring",
    shortLabel: "Online",
    tutorTags: [],
    queries: ["myp online tutor", "myp online tutors", "online classes for ib myp", "online tuition for ib myp"],
  },
];

export function getMypSubjectCatalogEntry(slug: string): MypSubjectCatalogEntry | undefined {
  return mypSubjectCatalog.find((entry) => entry.slug === slug);
}
