import { describe, expect, it } from "vitest";
import { buildAdmissionsSchema } from "../schema";

/**
 * An admissions page may only declare what it shows: a Service where it sells one and a
 * FAQPage where it lists questions. Neither may appear by default.
 */
describe("buildAdmissionsSchema", () => {
  const graph = (schema: Record<string, unknown>) => schema["@graph"] as Array<Record<string, unknown>>;
  const types = (schema: Record<string, unknown>) => graph(schema).map((node) => node["@type"]);

  it("emits only WebPage and BreadcrumbList unless a service or FAQs are passed", () => {
    const schema = buildAdmissionsSchema({
      path: "/admissions/success-stories/",
      name: "Success Stories",
      description: "d",
      crumb: "Success Stories",
    });
    expect(types(schema)).toEqual(["WebPage", "BreadcrumbList"]);
    expect(graph(schema)[0].mainEntity).toBeUndefined();
    expect((graph(schema)[1].itemListElement as Array<{ name: string }>).map((item) => item.name)).toEqual([
      "Home",
      "Admissions",
      "Success Stories",
    ]);
  });

  it("adds the Service and the FAQPage it is given, and ends the trail at Admissions on the hub", () => {
    const schema = buildAdmissionsSchema({
      path: "/admissions/",
      name: "Admissions",
      description: "d",
      service: { name: "Admissions consulting", serviceType: "University admissions consulting" },
      faqs: [{ question: "q", answer: "a" }],
    });
    expect(types(schema)).toEqual(["WebPage", "BreadcrumbList", "Service", "FAQPage"]);
    expect(graph(schema)[0].mainEntity).toEqual({ "@id": graph(schema)[2]["@id"] });
    expect(graph(schema)[1].itemListElement).toHaveLength(2);
  });
});
