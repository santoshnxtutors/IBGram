import type { Metadata } from "next";
import SuccessStoriesPage from "../successstories";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { ADMISSIONS_OG_IMAGE, buildAdmissionsSchema } from "../schema";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: "Success Stories",
  description:
    "Admissions success stories from students IB Gram has supported — their programmes and the universities they joined.",
  keywords: [
    "admissions success stories",
    "university admissions success stories",
    "IB student university admissions",
    "study abroad admissions results",
    "IB Gram admissions",
  ],
  alternates: {
    canonical: "/admissions/success-stories",
  },
  openGraph: {
    type: "website",
    url: "/admissions/success-stories",
    title: "Admissions Success Stories | IB Gram",
    description: "Students IB Gram has supported, their programmes and the universities they joined.",
    siteName: "IB Gram",
    images: [{ url: ADMISSIONS_OG_IMAGE, alt: "Admissions success stories at IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Admissions Success Stories | IB Gram",
    description: "Students IB Gram has supported, their programmes and the universities they joined.",
    images: [ADMISSIONS_OG_IMAGE],
  },
});

export default function Page() {
  return (
    <>
      <JsonLd
        data={buildAdmissionsSchema({
          path: "/admissions/success-stories/",
          name: "Admissions Success Stories",
          description: String(metadata.description),
          crumb: "Success Stories",
        })}
      />
      <SuccessStoriesPage />
    </>
  );
}
