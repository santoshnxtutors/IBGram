import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { allTutors } from "@/lib/tutor-data";

/**
 * /tutors/ passed every full Tutor (about, FAQs, qualifications, every location
 * row: ~7 KB each) to a client component, so all of it was serialised into the
 * page's RSC payload, 863 KB for 107 tutors, on top of the HTML.
 */

const full = {
  ...allTutors[0]!,
  about: "A long about section. ".repeat(200),
  faqs: [{ question: "How do lessons run?", answer: "Weekly, online. ".repeat(40) }],
};

vi.mock("@/lib/cms/public-tutors", () => ({ getPublicTutorsFromDb: vi.fn(async () => [full]) }));
vi.mock("@/lib/cms/tutor-reach", () => ({ getTutorReachDirectory: vi.fn(async () => []) }));
vi.mock("../TutorsClient", () => ({ default: () => null }));

const { default: TutorsPage } = await import("../page");
const { default: TutorsClient } = await import("../TutorsClient");

type ClientElement = ReactElement<{ tutors: Array<Record<string, unknown>> }>;

function findClient(node: ReactNode): ClientElement | undefined {
  if (!isValidElement(node)) return undefined;
  if (node.type === TutorsClient) return node as ClientElement;
  for (const child of Children.toArray((node.props as { children?: ReactNode }).children)) {
    const found = findClient(child);
    if (found) return found;
  }
  return undefined;
}

describe("the /tutors/ directory", () => {
  it("sends the browser only the fields the cards, search and quick view read", async () => {
    const client = findClient(await TutorsPage());
    const [sent] = client?.props.tutors ?? [];

    expect(sent).toMatchObject({ name: full.name, subject: full.subject, bio: full.bio, rate: full.rate });
    for (const heavy of ["about", "faqs", "qualifications", "locations", "methodology", "availableSectorSlugs"]) {
      expect(sent, `${heavy} is not rendered by the directory`).not.toHaveProperty(heavy);
    }
    expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(full).length / 3);
  });
});
