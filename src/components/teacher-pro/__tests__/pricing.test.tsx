import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ReactElement } from "react";

import TeacherProPage, { metadata } from "@/app/(marketing)/teacher-pro/page";
import { AlwaysFree, PRO_FEATURE_COPY, ProAdds, TeacherProPricing, rupees } from "../pricing";
import {
  ALWAYS_FREE,
  BILLING_INTERVALS,
  EARNED_PRO_MIN_CLASSES,
  FREE,
  PLAN_DEFINITIONS,
  PRICE,
  perMonth,
  savingAgainstShortest,
} from "@/lib/tutor/subscription";

/**
 * The public Teacher Pro page's figures come from the pricing module, or they
 * are a bug.
 *
 * A pricing page is the one surface where drift is expensive in both
 * directions: a stale low price we have to honour, or a stale high one that
 * reads as a bait-and-switch. These tests all assert against the module
 * rather than against a literal, so changing `PRICE` moves the page and the
 * test together — and hardcoding a figure back into the component fails them.
 */

const markup = (node: ReactElement) => renderToStaticMarkup(node);

/** `&#x20B9;999` once rendered — compare on the decoded text, not the entities. */
const text = (node: ReactElement) =>
  markup(node)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ");

describe("the three terms", () => {
  const rendered = text(<TeacherProPricing />);

  it("renders every price from PRICE rather than a hardcoded figure", () => {
    expect(BILLING_INTERVALS).toHaveLength(3);
    for (const interval of BILLING_INTERVALS) {
      expect(rendered).toContain(rupees(PRICE[interval].amount));
      expect(rendered).toContain(PRICE[interval].label);
    }
  });

  it("formats rupees with Indian digit grouping", () => {
    // Pins the format itself, which an assertion built from the module cannot:
    // ₹1699 and ₹1,699 both "come from PRICE".
    expect(rupees(1_699)).toBe("₹1,699");
    expect(rendered).toContain("₹1,699");
  });

  it("shows the per-month equivalent for each term, computed by perMonth", () => {
    for (const interval of BILLING_INTERVALS) {
      expect(rendered).toContain(`${rupees(perMonth(interval))} a month`);
    }
    // The arithmetic itself, so a wrong figure cannot pass by agreeing with a
    // wrong helper: 999/6, 1699/12, 2999/36.
    expect(perMonth("half")).toBe(167);
    expect(perMonth("year")).toBe(142);
    expect(perMonth("triennial")).toBe(83);
  });

  it("states each saving against the six-month rate, not an invented list price", () => {
    for (const interval of BILLING_INTERVALS) {
      const saving = savingAgainstShortest(interval);
      if (saving > 0) {
        expect(rendered).toContain(rupees(saving));
        expect(rendered).toContain(`less than paying the ${PRICE.half.label} rate`);
      }
    }
    // The shortest term is the baseline, so it can never show a saving.
    expect(savingAgainstShortest("half")).toBe(0);
  });

  it("marks the recommended and best-value terms", () => {
    expect(rendered).toContain("Most tutors pick this");
    expect(rendered).toContain("Lowest per month");
  });
});

describe("the earn-it-free route", () => {
  const rendered = text(<TeacherProPricing />);

  it("names the class count from EARNED_PRO_MIN_CLASSES", () => {
    expect(rendered).toContain(`Teach ${EARNED_PRO_MIN_CLASSES} classes in a month and that month is free`);
    expect(rendered).toContain(`At ${EARNED_PRO_MIN_CLASSES} or more`);
  });

  it("says the month is automatic and that an earned month extends a paid term", () => {
    expect(rendered).toContain("automatically");
    expect(rendered).toContain("added to the end of your term");
  });

  it("sits in the same grid as the terms, at the same width", () => {
    // Equal visual weight is the requirement; the two-column grid is how it is
    // met, so a refactor that demotes it to a footnote fails here.
    expect(markup(<TeacherProPricing />)).toContain("lg:grid-cols-2");
  });

  it("offers the free account and the jobs page as the way in", () => {
    // `next/link` normalises the trailing slash per `trailingSlash` config, which
    // is not loaded here, so match the path and not the app's final spelling.
    const html = markup(<TeacherProPricing />);
    expect(html).toContain('href="/join-as-tutor');
    expect(html).toContain('href="/ib-tutor-jobs');
  });
});

describe("what stays free", () => {
  const rendered = text(<AlwaysFree />);

  it("renders every ALWAYS_FREE line from the module", () => {
    expect(ALWAYS_FREE.length).toBeGreaterThan(0);
    for (const item of ALWAYS_FREE) {
      expect(rendered).toContain(item);
    }
  });

  it("says plainly that the free plan has no time limit", () => {
    expect(rendered).toContain("no trial window, no card");
  });
});

describe("what Pro adds", () => {
  const rendered = text(<ProAdds />);

  it("describes every gated feature in PLAN_DEFINITIONS.pro", () => {
    expect(PLAN_DEFINITIONS.pro.features.length).toBeGreaterThan(0);
    for (const feature of PLAN_DEFINITIONS.pro.features) {
      // A feature added to `Feature` without copy would be a typecheck error,
      // but one described and then dropped from the render would not be.
      expect(rendered).toContain(PRO_FEATURE_COPY[feature].name);
    }
    expect(rendered).not.toContain("undefined");
  });

  it("quotes the free plan's limits from FREE.limits", () => {
    expect(rendered).toContain(`The free plan keeps ${FREE.limits.templates}`);
    expect(rendered).toContain(`The free plan keeps ${FREE.limits.resources}`);
    expect(rendered).toContain(`previews ${FREE.limits.paperPreview} questions`);
  });

  it("sells only what a tutor can actually open today", () => {
    /**
     * This asserted the opposite until the IA/EE workspace shipped — it is now
     * `/studio/<id>/` view 5, with the criterion checklist, per-paragraph
     * criterion tags and a word count against the real limit.
     *
     * The rule the test is really guarding is unchanged and is the reason it
     * stays: **nothing is advertised as included until it has a surface.** So
     * it is written against the `shipped` flag rather than against a specific
     * feature, and an unshipped one added tomorrow has to say so.
     */
    expect(PLAN_DEFINITIONS.pro.features).toContain("ia-ee-document");

    for (const feature of PLAN_DEFINITIONS.pro.features) {
      const copy = PRO_FEATURE_COPY[feature];
      if (copy.shipped) continue;
      expect(
        rendered,
        `"${copy.name}" is not shipped, so the page must say so rather than sell it`,
      ).toContain("In build");
    }
  });
});

/**
 * The page itself, rendered.
 *
 * The blocks above prove the figures come from the module; they prove nothing
 * about whether `/teacher-pro/` renders. There is no dev server in CI and
 * `next build` is not run here, so without this the first thing to discover a
 * broken page would be production. `TeacherProPage` is a synchronous server
 * component with no data fetching, so static rendering it is the whole check.
 */
describe("the /teacher-pro/ page", () => {
  const html = markup(<TeacherProPage />);
  const rendered = text(<TeacherProPage />);

  /** Every heading tag, in document order. */
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));

  it("renders, and carries the price and the earn-it-free route", () => {
    expect(html.length).toBeGreaterThan(2_000);
    expect(rendered).not.toContain("undefined");
    expect(rendered).not.toContain("NaN");
    for (const interval of BILLING_INTERVALS) {
      expect(rendered).toContain(rupees(PRICE[interval].amount));
    }
    expect(rendered).toContain(`${EARNED_PRO_MIN_CLASSES} classes`);
    for (const item of ALWAYS_FREE) expect(rendered).toContain(item);
  });

  it("has exactly one h1 and never skips a heading level", () => {
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i += 1) {
      // Dropping back up the tree is fine; jumping h2 -> h4 is not.
      expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
    }
  });

  it("links to the tutor signup and the jobs pages with descriptive text", () => {
    expect(html).toContain('href="/join-as-tutor');
    expect(html).toContain('href="/ib-tutor-jobs');
    // A bare "click here" link is worth nothing to either a tutor or a crawler.
    expect(rendered).toContain("Apply to tutor IB and IGCSE students");
    expect(rendered).toContain("IB and IGCSE tutoring work on IBGram");
  });

  it("states the market comparison as a fact", () => {
    expect(rendered).toContain(rupees(3_999));
    expect(rendered).toContain("TutorTwin");
  });

  it("does not imply a term can be bought while checkout is switched off", () => {
    // There is no subscription checkout in the codebase; `/tutor/plan/` says so
    // too. Delete this test when one lands -- until then an acquisition page
    // that reads as buyable is the most expensive thing here to get wrong.
    expect(rendered).toContain("not switched on yet");
    expect(rendered).not.toMatch(/\bBuy (Teacher Pro|a term|now)\b/);
  });

  describe("its JSON-LD", () => {
    // One <script type="application/ld+json"> holding an @graph. `<` is escaped
    // to < on the way out, so undo that before parsing.
    const raw = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)?.[1];
    const graph = JSON.parse((raw ?? "{}").replace(/\\u003c/g, "<")) as {
      "@graph"?: Array<Record<string, unknown>>;
    };
    const nodes = graph["@graph"] ?? [];
    const node = (type: string) => nodes.find((n) => n["@type"] === type);

    it("is valid JSON and carries Breadcrumb, Product and FAQPage", () => {
      expect(raw).toBeTruthy();
      expect(nodes.map((n) => n["@type"]).sort()).toEqual(["BreadcrumbList", "FAQPage", "Product"]);
    });

    it("offers one Offer per term, priced from PRICE", () => {
      const offers = node("Product")?.offers as Array<Record<string, unknown>>;
      expect(offers).toHaveLength(BILLING_INTERVALS.length);
      for (const interval of BILLING_INTERVALS) {
        const offer = offers.find((o) => String(o.name).endsWith(PRICE[interval].label));
        expect(offer).toBeDefined();
        expect(offer?.price).toBe(String(PRICE[interval].amount));
        expect(offer?.priceCurrency).toBe(PRICE[interval].currency);
      }
    });

    it("asks between five and eight real questions, each with an answer", () => {
      const faqs = node("FAQPage")?.mainEntity as Array<Record<string, unknown>>;
      expect(faqs.length).toBeGreaterThanOrEqual(5);
      expect(faqs.length).toBeLessThanOrEqual(8);
      for (const faq of faqs) {
        expect(String(faq.name)).toMatch(/\?$/);
        const answer = (faq.acceptedAnswer as Record<string, unknown>).text;
        expect(String(answer).length).toBeGreaterThan(40);
        // Every question in the schema is also on the page, or the markup is
        // the kind Google calls hidden FAQ content.
        expect(rendered).toContain(String(faq.name));
      }
    });

    it('answers "do I lose my notes" with a plain no', () => {
      const faqs = node("FAQPage")?.mainEntity as Array<Record<string, unknown>>;
      const notes = faqs.find((f) => /lose my lesson notes/i.test(String(f.name)));
      expect(notes).toBeDefined();
      expect(String((notes?.acceptedAnswer as Record<string, unknown>).text)).toMatch(/^No\./);
    });
  });

  it("ships a title and description inside what Google renders", () => {
    // `resolvePageTitle` strips " | IB Gram" and returns a bare string so the
    // root layout's `template: "%s | IB Gram"` re-adds it once -- returning
    // `{ absolute }` instead is how it opts out when the brand is already in
    // the title. So the shipped title is the template applied, not the field.
    const field = metadata.title as string | { absolute: string };
    const shipped = typeof field === "string" ? `${field} | IB Gram` : field.absolute;

    expect(shipped).toMatch(/IB Gram$/);
    // One brand mention, not two.
    expect(shipped.match(/IB ?Gram/g)).toHaveLength(1);
    expect(shipped.length).toBeLessThanOrEqual(72);

    // What a tutor searches for, not what the business calls the product.
    expect(shipped.toLowerCase()).toContain("past papers");
    expect(shipped.toLowerCase()).toMatch(/tutor/);

    expect(String(metadata.description).length).toBeLessThanOrEqual(165);
    expect(String(metadata.description).length).toBeGreaterThan(70);
    expect(metadata.alternates?.canonical).toContain("/teacher-pro/");
  });
});
