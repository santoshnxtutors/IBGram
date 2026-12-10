import { breadcrumbJsonLd } from "@/components/seo-city/Breadcrumb";
import type { JsonLdObject } from "@/lib/seo/schema";
import { absoluteUrl, SITE_URL } from "@/lib/seo/slug-utils";

/** The share image the three admissions pages restate in their openGraph and twitter blocks. */
export const ADMISSIONS_OG_IMAGE = absoluteUrl("/images/ib-gram-city-og.png");

/**
 * WebPage + BreadcrumbList for an admissions page, plus a Service where the page sells one
 * and a FAQPage where it shows questions.
 *
 * Only what is visibly on the page goes in: the score figures, star rows and student
 * results on these pages are deliberately not marked up as ratings or reviews.
 */
export function buildAdmissionsSchema(page: {
  path: string;
  name: string;
  description: string;
  /** Label of this page's own crumb under Admissions; leave out on /admissions/ itself. */
  crumb?: string;
  service?: { name: string; serviceType: string };
  faqs?: Array<{ question: string; answer: string }>;
}): JsonLdObject {
  const url = absoluteUrl(page.path);
  const serviceId = page.service ? `${url}#service` : undefined;

  const graph: JsonLdObject[] = [
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: page.name,
      description: page.description,
      inLanguage: "en",
      breadcrumb: { "@id": `${url}#breadcrumb` },
      mainEntity: serviceId ? { "@id": serviceId } : undefined,
    },
    {
      ...breadcrumbJsonLd([
        { name: "Home", url: absoluteUrl("/") },
        { name: "Admissions", url: absoluteUrl("/admissions/") },
        ...(page.crumb ? [{ name: page.crumb, url }] : []),
      ]),
      "@id": `${url}#breadcrumb`,
    },
  ];

  if (page.service) {
    graph.push({
      "@type": "Service",
      "@id": serviceId,
      name: page.service.name,
      serviceType: page.service.serviceType,
      description: page.description,
      url,
      provider: { "@type": "EducationalOrganization", "@id": `${SITE_URL}/#organization`, name: "IB Gram", url: SITE_URL },
      audience: { "@type": "EducationalAudience", educationalRole: "student" },
    });
  }

  if (page.faqs?.length) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      mainEntity: page.faqs.map((faq) => ({
        "@type": "Question",
        name: faq.question,
        acceptedAnswer: { "@type": "Answer", text: faq.answer },
      })),
    });
  }

  return { "@context": "https://schema.org", "@graph": graph };
}
