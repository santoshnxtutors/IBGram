import { describe, expect, it } from "vitest";

import { DELETION_GRACE_DAYS, deletionNotice, deletionSchedule } from "../account-deletion";
import { cancelledByLabel, coversLabel } from "../class-facts";
import { documentText, nextBody } from "../iaee-text";

const DAY = 86_400_000;

describe("30-day deletion window", () => {
  it("schedules exactly 30 days out and counts days left upwards", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const { scheduledFor } = deletionSchedule(now);
    expect(scheduledFor.getTime() - now.getTime()).toBe(DELETION_GRACE_DAYS * DAY);
    expect(deletionNotice(scheduledFor, now)?.daysLeft).toBe(30);
    // An hour before the erase still reads "1 day", never "0 days".
    expect(deletionNotice(scheduledFor, new Date(scheduledFor.getTime() - 3_600_000))?.daysLeft).toBe(1);
    expect(deletionNotice(null, now)).toBeNull();
  });
});

describe("class facts", () => {
  it("labels only known attributions", () => {
    expect(cancelledByLabel("tutor")).toBe("Cancelled by you");
    expect(cancelledByLabel("student")).toBe("Cancelled by the family");
    expect(cancelledByLabel("operations")).toBeNull();
    expect(cancelledByLabel(null)).toBeNull();
  });

  it("says what a line paid for", () => {
    const session = { subject: "Physics HL", scheduledAt: new Date("2026-12-03T10:00:00Z") };
    expect(coversLabel({ kind: "payment", session })).toMatch(/^Pays for Physics HL on 3 Dec 2026$/);
    expect(coversLabel({ kind: "payment", session: null })).toBeNull();
    expect(coversLabel({ kind: "package", session, packageSubject: "Maths AA" })).toMatch(/^Maths AA package · class on/);
    expect(coversLabel({ kind: "package", packageSubject: null })).toBe("Package lesson");
  });
});

describe("IA / EE text codec", () => {
  let n = 0;
  const fresh = () => ({ id: `new-${++n}`, nonce: 1000 + n });

  it("keeps a plain-text body plain", () => {
    expect(documentText("Intro\n\nMethod")).toBe("Intro\n\nMethod");
    expect(nextBody("Intro", "Intro\n\nMore", fresh)).toBe("Intro\n\nMore");
  });

  it("edits a Studio document without flattening it", () => {
    const studio = JSON.stringify({
      setId: "ee",
      title: "EE",
      checklist: { A: "drafted" },
      paragraphs: [
        { id: "p1", version: 3, versionNonce: 1, text: "Intro", criterion: "A" },
        { id: "p2", version: 1, versionNonce: 2, text: "Old method", criterion: null },
        { id: "p3", version: 1, versionNonce: 3, text: "Cut me", criterion: null },
        { id: "p0", version: 2, versionNonce: 4, text: "long gone", criterion: null, deleted: true },
      ],
    });
    expect(documentText(studio)).toBe("Intro\n\nOld method\n\nCut me");

    const saved = JSON.parse(nextBody(studio, "Intro\n\nNew method", fresh)) as {
      setId: string;
      checklist: Record<string, string>;
      paragraphs: Array<{ id: string; version: number; text: string; deleted?: boolean; criterion: string | null }>;
    };
    expect(saved.setId).toBe("ee");
    expect(saved.checklist).toEqual({ A: "drafted" });
    const byId = new Map(saved.paragraphs.map((p) => [p.id, p]));
    expect(byId.get("p1")).toMatchObject({ version: 3, text: "Intro", criterion: "A" });
    expect(byId.get("p2")).toMatchObject({ version: 2, text: "New method" });
    expect(byId.get("p3")).toMatchObject({ version: 2, deleted: true });
    expect(byId.get("p0")).toMatchObject({ deleted: true, version: 2 });

    // Appended text becomes a new paragraph, and reads back as typed.
    const grown = nextBody(studio, "Intro\n\nOld method\n\nCut me\n\nConclusion", fresh);
    expect(documentText(grown)).toBe("Intro\n\nOld method\n\nCut me\n\nConclusion");
  });
});
