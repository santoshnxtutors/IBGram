import { describe, expect, it } from "vitest";

import {
  REVISION_EVERY_MS,
  type Paragraph,
  documentText,
  mergeParagraphs,
  paragraphsFromText,
  restoreOnto,
  revisionPlan,
  visible,
} from "../iaee";

const p = (id: string, text: string, version = 1, criterion: string | null = null): Paragraph => ({
  id,
  version,
  versionNonce: 7,
  text,
  criterion,
});

describe("the stored text", () => {
  it("round-trips, keeping ids and tags on unchanged paragraphs", () => {
    const local = [p("a", "First", 4, "A"), p("b", "Gone", 2), { ...p("c", "Deleted"), deleted: true }];
    expect(documentText(local)).toBe("First\n\nGone");

    const back = paragraphsFromText("First\n\n  New one  ", local);
    expect(back[0]).toMatchObject({ id: "a", version: 4, criterion: "A" });
    expect(back[1]).toMatchObject({ text: "New one", version: 1, criterion: null });
    // Two browsers loading the same body build the same paragraph.
    expect(paragraphsFromText("First\n\nNew one", local)[1]!.id).toBe(back[1]!.id);
  });
});

describe("restoreOnto", () => {
  it("produces edits the other browser accepts", () => {
    const peer = [p("a", "Current", 5), p("b", "Also current", 3)];
    const restored = paragraphsFromText("Current\n\nOld paragraph", peer);
    const next = restoreOnto(peer, restored, () => 1);

    // On the peer, merging the restore must give exactly the restored text.
    const merged = mergeParagraphs(peer, next);
    expect(visible(merged).map((x) => x.text)).toEqual(["Current", "Old paragraph"]);
    expect(merged.find((x) => x.id === "b")?.deleted).toBe(true);
  });
});

describe("revisionPlan", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  it("folds one person's typing, starts a new entry for a new author or after a pause", () => {
    const recent = { createdAt: new Date(now.getTime() - 60_000), authorUserId: "u1" };
    expect(revisionPlan(null, "u1", now)).toBe("create");
    expect(revisionPlan(recent, "u1", now)).toBe("update");
    expect(revisionPlan(recent, "u2", now)).toBe("create");
    expect(revisionPlan({ ...recent, createdAt: new Date(now.getTime() - REVISION_EVERY_MS) }, "u1", now)).toBe("create");
  });
});
