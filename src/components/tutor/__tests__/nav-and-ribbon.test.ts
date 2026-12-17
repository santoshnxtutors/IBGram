import { describe, expect, it } from "vitest";

import { GROUPS, FOOTER_LINKS, TAB_KEYS, groupOf, isActive, onPath } from "../nav";
import { minuteOfDay, ribbonBlocks, ribbonSummary } from "../day-ribbon";
import type { TodayClass } from "../today-column";

describe("the tutor nav table", () => {
  it("lists every destination once across the groups and the footer", () => {
    const hrefs = [
      ...GROUPS.flatMap((group) => [group.href, ...(group.children ?? []).map((child) => child.href)]),
      ...FOOTER_LINKS.map((link) => link.href),
    ];
    // A group's own href is also its first child.
    const unique = new Set(hrefs);
    const groupsLeadingChild = GROUPS.filter((group) => group.children?.[0]?.href === group.href).length;
    expect(hrefs.length - unique.size).toBe(groupsLeadingChild);
  });

  it("puts four groups on the phone's tabs; the rest are behind More", () => {
    expect(TAB_KEYS).toEqual(["today", "classes", "work", "messages"]);
  });

  it("lights a group on any of its sibling pages, and its child exactly", () => {
    expect(isActive("/tutor/schedule", "/tutor/homework/")).toBe(true);
    expect(isActive("/tutor/earnings", "/tutor/invoices/abc/")).toBe(true);
    expect(isActive("/tutor/profile", "/tutor/standing")).toBe(true);
    expect(onPath("/tutor/work", "/tutor/requests")).toBe(false);
    expect(groupOf("/tutor/proposals/")?.key).toBe("work");
    expect(groupOf("/tutor/")?.key).toBe("today");
    expect(groupOf("/tutor/settings/")).toBeUndefined();
    // Team licences sit in Classes but live outside the dashboard.
    expect(GROUPS.find((g) => g.key === "classes")?.children?.some((c) => c.href === "/licences")).toBe(true);
  });
});

const IST = "Asia/Kolkata";
// 12 Dec 2026, 10:00 IST
const NOW = Date.UTC(2026, 11, 12, 4, 30);
const at = (hh: number, mm = 0) => Date.UTC(2026, 11, 12, hh - 5, mm - 30);
const klass = (id: string, hh: number, extra: Partial<TodayClass> = {}): TodayClass => ({
  id,
  startsAt: at(hh),
  durationMins: 60,
  studentName: id,
  subject: "Maths AA HL",
  ...extra,
});

describe("the Day Ribbon", () => {
  it("reads minutes on the tutor's clock", () => {
    expect(minuteOfDay(NOW, IST)).toBe(10 * 60);
  });

  it("marks done, live, next and later in time order", () => {
    const blocks = ribbonBlocks(
      [klass("later", 18), klass("done", 8), klass("live", 9, { durationMins: 90 }), klass("next", 16), klass("off", 12, { cancelled: true })],
      NOW,
    );
    expect(blocks.map((block) => `${block.klass.id}:${block.state}`)).toEqual([
      "done:done",
      "live:live",
      "off:cancelled",
      "next:next",
      "later:later",
    ]);
  });

  it("summarises the day in one line", () => {
    expect(ribbonSummary([klass("a", 8), klass("b", 16), klass("c", 18)], NOW, IST)).toBe(
      "3 classes · 1 done · next in 6h · free after 19:00",
    );
    expect(ribbonSummary([], NOW, IST)).toBe("No classes today");
    expect(ribbonSummary([klass("a", 12, { cancelled: true })], NOW, IST)).toBe("Today's classes are cancelled");
  });
});
