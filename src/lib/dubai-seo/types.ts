/**
 * Dubai head-term SEO pages: exact-match URLs like /ib-tutor-dubai/ that
 * target the search queries Google users actually type. Reuses the
 * CountrySeoPage shape so CountryLanding renders them unchanged.
 */

import type {
  CountryFaq,
  CountryMode,
  CountryProcessStep,
  CountryProgramme,
  CountryRegion,
  CountrySchoolCluster,
  CountrySection,
  CountryStat,
  CountrySubject,
  CountryWhyPoint,
} from "@/lib/country-seo/types";

export type DubaiSeoPageKind =
  | "head-term"
  | "subject"
  | "subject-level"
  | "area"
  | "school"
  | "long-tail";

export interface DubaiSeoPageMeta {
  slug: string;
  path: string;
  kind: DubaiSeoPageKind;
  board: "IB" | "IGCSE" | "IB + IGCSE";
  subject: string;
  level: string;
  city: string;
  area: string;
  school: string;
  primaryKeyword: string;
  h1: string;
  title: string;
  metaDescription: string;
  parentPath: string;
  uniqueAngle: string;
  lastUpdated: string;
}

export interface DubaiSeoContent {
  slug: string;
  title?: string;
  metaDescription?: string;
  h1?: string;
  heroEyebrow: string;
  heroSubtitle: string;
  heroTrustPoints: string[];
  heroStats: CountryStat[];
  tutorsIntro: string;
  intro: CountrySection;
  programmesIntro: string;
  programmes: CountryProgramme[];
  subjectsIntro: string;
  subjects: CountrySubject[];
  igcseSubjectsIntro?: string;
  igcseSubjects?: CountrySubject[];
  regionsTitle?: string;
  regionsIntro: string;
  regions: CountryRegion[];
  schoolClusters: CountrySchoolCluster[];
  schoolDisclaimer: string;
  modesIntro: string;
  modes: CountryMode[];
  sections: CountrySection[];
  process: CountryProcessStep[];
  whyPoints: CountryWhyPoint[];
  faqs: CountryFaq[];
  closingHeading: string;
  closingBody: string;
  localKeywords: string[];
}

export interface DubaiSeoPage extends DubaiSeoPageMeta {
  content: DubaiSeoContent;
}

export type {
  CountryFaq,
  CountryMode,
  CountryProcessStep,
  CountryProgramme,
  CountryRegion,
  CountrySchoolCluster,
  CountrySection,
  CountryStat,
  CountrySubject,
  CountryWhyPoint,
};
