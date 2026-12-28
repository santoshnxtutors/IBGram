import { describe, expect, it } from "vitest";

import { CHECKED_TYPES, requiredPropertyIssues } from "../schema-required.mjs";

/** Shapes copied from what the site's templates actually emit. */
const GOOD = {
  faq: {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      { "@type": "Question", name: "Is it online?", acceptedAnswer: { "@type": "Answer", text: "Yes." } },
      { "@type": "Question", name: "Which boards?", acceptedAnswer: { "@type": "Answer", text: "IB and IGCSE." } },
    ],
  },
  breadcrumbs: {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: "https://www.ibgram.com/" },
      { "@type": "ListItem", position: 2, name: "Dubai", item: { "@id": "https://www.ibgram.com/uae/dubai/", name: "Dubai" } },
      // The last crumb is the page itself and may omit `item`.
      { "@type": "ListItem", position: "3", name: "IB Maths" },
    ],
  },
  business: {
    "@type": ["EducationalOrganization", "LocalBusiness"],
    "@id": "https://www.ibgram.com/#organization",
    name: "IB Gram",
    address: { "@type": "PostalAddress", addressLocality: "Gurugram" },
  },
  remoteJob: {
    "@type": "JobPosting",
    title: "IB Maths tutor",
    description: "Teach DP Maths AA online.",
    datePosted: "2026-12-01T00:00:00.000Z",
    hiringOrganization: { "@type": "Organization", name: "IB Gram" },
    jobLocationType: "TELECOMMUTE",
    applicantLocationRequirements: [{ "@type": "Country", name: "IN" }],
  },
  product: {
    "@type": "Product",
    name: "IBGram Pro",
    image: "https://www.ibgram.com/images/ib-gram-city-og.png",
    aggregateRating: { "@type": "AggregateRating", ratingValue: "4.8", reviewCount: "156" },
    review: { "@type": "Review", author: { "@type": "Person", name: "IB Tutor" }, reviewRating: { "@type": "Rating", ratingValue: "5" } },
    offers: [{ "@type": "Offer", price: "499", priceCurrency: "INR" }],
  },
  graph: {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Service", name: "IB tutoring", provider: { "@type": "Organization", "@id": "https://www.ibgram.com/#organization" } },
      {
        "@type": "ItemList",
        itemListElement: [{ "@type": "ListItem", position: 1, item: { "@type": "Course", name: "DP Physics", description: "HL and SL." } }],
      },
      { "@type": "Person", name: "A. Tutor" },
    ],
  },
};

describe("requiredPropertyIssues", () => {
  it.each(Object.entries(GOOD))("passes the site's real %s markup", (_name, value) => {
    expect(requiredPropertyIssues(value)).toEqual([]);
  });

  it("checks the types the site emits", () => {
    for (const type of ["FAQPage", "BreadcrumbList", "LocalBusiness", "Course", "JobPosting", "Product", "Person", "Service"]) {
      expect(CHECKED_TYPES).toContain(type);
    }
  });

  it("names each FAQ question missing its name or answer text", () => {
    const issues = requiredPropertyIssues({
      "@type": "FAQPage",
      mainEntity: [
        { "@type": "Question", name: "Fine?", acceptedAnswer: { "@type": "Answer", text: "Yes." } },
        { "@type": "Question", name: "", acceptedAnswer: { "@type": "Answer", text: "No name above." } },
        { "@type": "Question", name: "No answer text", acceptedAnswer: { "@type": "Answer", text: "  " } },
        { "@type": "Question", name: "No answer at all" },
      ],
    });
    expect(issues).toEqual([
      "FAQPage: question 2 has no name",
      "FAQPage: question 3 has no acceptedAnswer.text",
      "FAQPage: question 4 has no acceptedAnswer.text",
    ]);
  });

  it("flags an FAQPage with no questions", () => {
    expect(requiredPropertyIssues({ "@type": "FAQPage", mainEntity: [] })).toEqual(["FAQPage: mainEntity has no questions"]);
    expect(requiredPropertyIssues({ "@type": "FAQPage" })).toEqual(["FAQPage: mainEntity has no questions"]);
  });

  it("requires position and name on every crumb, and item on all but the last", () => {
    const issues = requiredPropertyIssues({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", name: "Home", item: "https://www.ibgram.com/" },
        { "@type": "ListItem", position: 2, item: "https://www.ibgram.com/uae/" },
        { "@type": "ListItem", position: 3, name: "Dubai" },
        { "@type": "ListItem", position: 4, name: "IB Maths" },
      ],
    });
    expect(issues).toEqual([
      "BreadcrumbList: item 1 has no position",
      "BreadcrumbList: item 2 has no name",
      "BreadcrumbList: item 3 has no item URL",
    ]);
    expect(requiredPropertyIssues({ "@type": "BreadcrumbList", itemListElement: [] })).toEqual([
      "BreadcrumbList: itemListElement is empty",
    ]);
  });

  it("requires name and address on a LocalBusiness, including one with two types", () => {
    expect(requiredPropertyIssues({ "@type": ["EducationalOrganization", "LocalBusiness"], name: "IB Gram" })).toEqual([
      "LocalBusiness: no address",
    ]);
    expect(requiredPropertyIssues({ "@type": "LocalBusiness", address: {} })).toEqual([
      "LocalBusiness: no name",
      "LocalBusiness: no address",
    ]);
  });

  it("finds a broken Course nested inside an ItemList in an @graph", () => {
    const issues = requiredPropertyIssues({
      "@graph": [{ "@type": "ItemList", itemListElement: [{ "@type": "ListItem", position: 1, item: { "@type": "Course", name: "DP Physics" } }] }],
    });
    expect(issues).toEqual(["Course: no description"]);
  });

  it("requires a location on an on-site JobPosting but not on a remote one", () => {
    const onsite = { ...GOOD.remoteJob, jobLocationType: undefined, applicantLocationRequirements: undefined };
    expect(requiredPropertyIssues(onsite)).toEqual([
      "JobPosting: no jobLocation (or jobLocationType TELECOMMUTE with applicantLocationRequirements)",
    ]);
    expect(requiredPropertyIssues({ "@type": "JobPosting", title: "X" })).toEqual([
      "JobPosting: no description",
      "JobPosting: no datePosted",
      "JobPosting: no hiringOrganization",
      "JobPosting: no jobLocation (or jobLocationType TELECOMMUTE with applicantLocationRequirements)",
    ]);
  });

  it("requires a Product to carry offers, a review or a rating", () => {
    expect(requiredPropertyIssues({ "@type": "Product", name: "Pro" })).toEqual(["Product: no offers, review or aggregateRating"]);
  });

  it("skips an @id reference but flags a nameless Person or Service", () => {
    expect(requiredPropertyIssues({ "@type": "Person", "@id": "https://www.ibgram.com/#founder" })).toEqual([]);
    expect(requiredPropertyIssues([{ "@type": "Person", jobTitle: "Tutor" }, { "@type": "Service", name: " " }])).toEqual([
      "Person: no name",
      "Service: no name",
    ]);
  });

  it("ignores types it has no rule for, and non-objects", () => {
    expect(requiredPropertyIssues({ "@type": "WebPage" })).toEqual([]);
    expect(requiredPropertyIssues(null)).toEqual([]);
    expect(requiredPropertyIssues("FAQPage")).toEqual([]);
  });
});
