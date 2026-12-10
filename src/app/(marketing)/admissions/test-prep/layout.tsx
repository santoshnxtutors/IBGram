import type { Metadata } from "next";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { ADMISSIONS_OG_IMAGE, buildAdmissionsSchema } from "../schema";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

// page.tsx is a client component, so its metadata lives here. Without it the
// page inherited the homepage title, description and canonical.
export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "SAT, GRE, GMAT, IELTS & TOEFL Test Prep Tutors | IB Gram" },
  description:
    "1:1 test prep tutoring for SAT, GRE, GMAT, IELTS, TOEFL, ACT, AP, PTE and more, with diagnostic mocks, targeted drills and score tracking.",
  keywords: [
    "SAT tutor",
    "GRE tutor",
    "GMAT tutor",
    "IELTS tutor",
    "TOEFL tutor",
    "ACT tutor",
    "AP tutor",
    "PTE tutor",
    "test prep tutoring",
    "online test prep tutor",
  ],
  alternates: { canonical: "/admissions/test-prep" },
  openGraph: {
    type: "website",
    url: "/admissions/test-prep",
    title: "SAT, GRE, GMAT, IELTS & TOEFL Test Prep Tutors | IB Gram",
    description: "1:1 test prep tutoring with diagnostic mocks, targeted drills and score tracking.",
    siteName: "IB Gram",
    images: [{ url: ADMISSIONS_OG_IMAGE, alt: "Test prep tutoring at IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "SAT, GRE, GMAT, IELTS & TOEFL Test Prep Tutors | IB Gram",
    description: "1:1 test prep tutoring with diagnostic mocks, targeted drills and score tracking.",
    images: [ADMISSIONS_OG_IMAGE],
  },
});

export default function TestPrepLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <JsonLd
        data={buildAdmissionsSchema({
          path: "/admissions/test-prep/",
          name: "SAT, GRE, GMAT, IELTS & TOEFL Test Prep Tutors",
          description: String(metadata.description),
          crumb: "Test Prep",
          service: { name: "Test prep tutoring", serviceType: "Standardised test preparation" },
        })}
      />
      {children}
    </>
  );
}
