import { describe, expect, it } from "vitest";

import {
  type TutorResource,
  groupBySubject,
  isResourceKind,
  resourceLinkKey,
  safeResourceUrl,
  validateResource,
} from "../resources";

/**
 * The tutor's resources library — teacherplan.md §7 Phase T3.
 *
 * Two of these blocks are security tests rather than feature tests: the URL
 * allow-list, because a resource list is rendered to students, and the
 * attachment key, because the obvious composite unique silently does nothing
 * in Postgres.
 */

const resource = (over: Partial<TutorResource> = {}): TutorResource => ({
  id: "r1",
  title: "Projectiles worksheet",
  description: null,
  kind: "file",
  assetId: "a1",
  url: null,
  subject: "Physics HL",
  createdAt: new Date("2026-11-01T10:00:00Z"),
  ...over,
});

describe("the attachment key, which is what makes the UNIQUE real", () => {
  /**
   * Postgres treats NULLs in a unique index as DISTINCT. A composite unique
   * over (resourceId, sessionId, studentId) therefore does NOT constrain a
   * student attachment at all — its sessionId is null, so two identical rows
   * are both allowed. The bug looks tested because the session case passes.
   */
  it("gives the same resource on the same session one key", () => {
    const a = resourceLinkKey("r1", { kind: "session", sessionId: "s1" });
    const b = resourceLinkKey("r1", { kind: "session", sessionId: "s1" });
    expect(a).toBe(b);
  });

  it("gives the same resource on the same STUDENT one key — the case the composite unique misses", () => {
    const a = resourceLinkKey("r1", { kind: "student", studentId: "u1" });
    const b = resourceLinkKey("r1", { kind: "student", studentId: "u1" });
    expect(a).toBe(b);
  });

  it("never produces a null or empty key", () => {
    for (const target of [
      { kind: "session", sessionId: "s1" },
      { kind: "student", studentId: "u1" },
    ] as const) {
      const key = resourceLinkKey("r1", target);
      expect(key).toBeTruthy();
      expect(key).not.toContain("null");
      expect(key).not.toContain("undefined");
    }
  });

  it("keeps a session attachment and a student attachment distinct", () => {
    expect(resourceLinkKey("r1", { kind: "session", sessionId: "x" })).not.toBe(
      resourceLinkKey("r1", { kind: "student", studentId: "x" }),
    );
  });

  it("cannot be made to collide by ids that concatenate the same way", () => {
    // Separator is a character a cuid cannot contain, so ("ab","") and ("a","b")
    // stay apart. A "-" separator would collide here.
    expect(resourceLinkKey("ab", { kind: "session", sessionId: "" })).not.toBe(
      resourceLinkKey("a", { kind: "session", sessionId: "b" }),
    );
  });
});

describe("link safety, because this list is rendered to students", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
  ])("refuses %s", (hostile) => {
    expect(safeResourceUrl(hostile)).toBeNull();
  });

  it("accepts ordinary http and https", () => {
    expect(safeResourceUrl("https://www.desmos.com/calculator")).toBe("https://www.desmos.com/calculator");
    expect(safeResourceUrl("http://example.com/worksheet.pdf")).toBe("http://example.com/worksheet.pdf");
  });

  it("accepts what people actually paste — a bare domain", () => {
    expect(safeResourceUrl("example.com/worksheet.pdf")).toBe("https://example.com/worksheet.pdf");
  });

  it("never throws on unparseable input, because it is called from a render path", () => {
    for (const junk of ["", "   ", "::::", "ht!tp://x", null, undefined]) {
      expect(() => safeResourceUrl(junk as string)).not.toThrow();
    }
    expect(safeResourceUrl(null)).toBeNull();
  });

  it("does not let a scheme sneak past by casing or leading space", () => {
    expect(safeResourceUrl("  JavaScript:alert(1)")).toBeNull();
    expect(safeResourceUrl("JAVASCRIPT:alert(1)")).toBeNull();
  });
});

describe("validation", () => {
  it("accepts a complete file resource and a complete link resource", () => {
    expect(validateResource(resource())).toEqual([]);
    expect(validateResource(resource({ kind: "link", assetId: null, url: "https://example.com" }))).toEqual([]);
  });

  it("catches a link with no url, which would render as a dead entry", () => {
    const problems = validateResource(resource({ kind: "link", assetId: null, url: null }));
    expect(problems.join(" ")).toMatch(/paste the link/i);
  });

  it("catches a file with no file", () => {
    expect(validateResource(resource({ assetId: null })).join(" ")).toMatch(/choose a file/i);
  });

  it("catches an unsafe url at save time, not only at render time", () => {
    const problems = validateResource(resource({ kind: "link", assetId: null, url: "javascript:alert(1)" }));
    expect(problems.join(" ")).toMatch(/web address/i);
  });

  it("refuses an unknown kind without then reporting every other field too", () => {
    const problems = validateResource({ title: "x", kind: "folder" as never });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/file or a link/i);
  });

  it("knows which kinds exist", () => {
    expect(isResourceKind("file")).toBe(true);
    expect(isResourceKind("link")).toBe(true);
    expect(isResourceKind("folder")).toBe(false);
    expect(isResourceKind(null)).toBe(false);
  });
});

describe("grouping the library", () => {
  it("groups by subject, newest first inside each group", () => {
    const groups = groupBySubject([
      resource({ id: "old", subject: "Physics HL", createdAt: new Date("2026-01-01") }),
      resource({ id: "new", subject: "Physics HL", createdAt: new Date("2026-11-01") }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.items.map((r) => r.id)).toEqual(["new", "old"]);
  });

  it("keeps untagged material visible, under its own heading, last", () => {
    // Dropping it would make the library look lossy. An untagged worksheet is
    // still a worksheet.
    const groups = groupBySubject([
      resource({ id: "untagged", subject: null }),
      resource({ id: "physics", subject: "Physics HL" }),
    ]);

    expect(groups.map((g) => g.subject)).toEqual(["Physics HL", "Not filed under a subject"]);
    expect(groups.at(-1)!.items.map((r) => r.id)).toEqual(["untagged"]);
  });

  it("treats whitespace-only subjects as untagged rather than making a blank heading", () => {
    const groups = groupBySubject([resource({ subject: "   " })]);
    expect(groups[0]!.subject).toBe("Not filed under a subject");
  });

  it("returns nothing for an empty library rather than an empty heading", () => {
    expect(groupBySubject([])).toEqual([]);
  });
});
