/**
 * Tutor hiring pages — /tutor-jobs/…
 *
 * The types mirror the Saudi pattern: a lightweight meta type for the matrix/sitemap,
 * and a full page type with content shards loaded lazily.
 */

export type HiringPageType = "master-hub" | "country-hub" | "programme-hub" | "subject-hub" | "leaf" | "india-hub" | "india-city-hub" | "india-leaf" | "city-hub" | "city-leaf";

export type HiringTier = "A" | "B" | "C" | "D";

export type RoleStatus = "open" | "paused";

export interface HiringPageMeta {
  slug: string;
  path: string;
  segments: string[];
  pageType: HiringPageType;
  tier: HiringTier | null;
  country: string | null;
  countryCode: string | null;
  programme: string | null;
  roleSlug: string | null;
  roleName: string | null;
  city: string | null;
  hreflangCode: string | null;
  hreflangCluster: string | null;
  title: string;
  metaDescription: string;
  h1: string;
  ogLocale: string;
}

export interface HiringFaq {
  question: string;
  answer: string;
}

export interface HiringTable {
  caption: string;
  columns: string[];
  rows: string[][];
}

export interface HiringSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
  table?: HiringTable;
}

export interface HiringPageContent {
  heroEyebrow: string;
  heroSubtitle: string;
  heroChips: string[];
  shortAnswer: string;
  opening: HiringSection;
  qualityBar: HiringSection;
  countryBlock: HiringSection | null;
  curriculumBridge: HiringSection | null;
  subjectDepth: HiringSection | null;
  hoursTable: HiringTable | null;
  selectionSteps: string[];
  faqs: HiringFaq[];
  relatedRoles: Array<{ label: string; href: string }>;
  relatedCountries: Array<{ label: string; href: string }>;
  closingBody: string;
}

export interface HiringPage extends HiringPageMeta {
  content: HiringPageContent;
}

export interface RegistryEntry {
  slug: string;
  status: RoleStatus;
  datePosted: string;
  identifier: string;
}
