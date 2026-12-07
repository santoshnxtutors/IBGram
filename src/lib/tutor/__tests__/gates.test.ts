import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  FREE,
  PRICE,
  PRO,
  type StoredSubscription,
  entitlementOf,
  freeEntitlement,
  hasFeature,
  maySeeMarkscheme,
  paperAllowance,
  upgradeLine,
  withinLimit,
} from "../subscription";

/**
 * Where the paywall is, and — the half that matters — where it is not.
 *
 * Two kinds of test here, and the second kind is the reason the file exists.
 *
 * **Behavioural.** `paperAllowance`, `maySeeMarkscheme` and `withinLimit` are
 * pure, so what a free tutor may do is decided by arithmetic that can be
 * checked exhaustively without a database.
 *
 * **Structural.** The dangerous mistakes in a paywall are not wrong answers,
 * they are gates in the wrong *place*: a limit checked above the edit branch
 * locks a downgraded tutor out of their own saved work; a plan check on
 * `recallBreakoutsAction` strands a class in side rooms when a card expires
 * mid-lesson; a markscheme fetched and then hidden in the UI is a markscheme
 * devtools can read. None of those is visible to a unit test of the gate
 * function — every one of them is visible in the source. So these assertions
 * read the source and check the ORDER of things.
 *
 * The negative assertions are not padding. Attendance, lesson notes, parent
 * reports and joining the Studio must never be gated — each one either
 * produces a renewal or pays IBGram a commission, so gating it would charge a
 * tutor for the privilege of earning us money. A test that fails the moment
 * one of those files learns the word `hasFeature` is the only thing that keeps
 * that true a year from now.
 */

const root = process.cwd();

const PAPER_ACTIONS = "src/app/(dashboard)/studio/[sessionId]/paper-actions.ts";
const OPS_ACTIONS = "src/app/(dashboard)/studio/[sessionId]/ops-actions.ts";
const LIBRARY_ACTIONS = "src/app/(dashboard)/tutor/_lib/t3-library-actions.ts";
const SUBSCRIPTION_DATA = "src/app/(dashboard)/tutor/_lib/subscription-data.ts";

function read(relative: string): string {
  return readFileSync(path.join(root, relative), "utf8");
}

/**
 * The source with its comments removed.
 *
 * Absence is asserted against code, never against prose: a file is allowed to
 * say "no plan check here, ever" — `ops-actions.ts` does — without the word in
 * the sentence failing the test that enforces it.
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/**
 * One function's body, by name, comments of the NEXT function included and
 * then stripped by `code`.
 *
 * Throws rather than returning empty when the name is gone, so renaming an
 * action fails this file loudly instead of turning every assertion about it
 * into a vacuous pass.
 */
function fnBody(source: string, name: string): string {
  const at = source.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`${name} no longer exists — the gate tests for it are now meaningless.`);
  const rest = source.slice(at + 1);
  const next = rest.search(/\n(?:export )?(?:async )?function /);
  return code(next < 0 ? rest : rest.slice(0, next));
}

/** Every way a file can reach for the plan. */
const GATE_WORDS = [
  "hasFeature",
  "maySeeMarkscheme",
  "paperAllowance",
  "withinLimit",
  "loadEntitlement",
  "entitlementOf",
  "upgradeLine",
  "planOf",
  "Entitlement",
] as const;

function gateWordsIn(source: string): string[] {
  return GATE_WORDS.filter((word) => source.includes(word));
}

const proRow = (over: Partial<NonNullable<StoredSubscription>> = {}): StoredSubscription => ({
  plan: "pro",
  status: "active",
  source: "paid",
  currentPeriodEnd: new Date("2026-06-01T00:00:00Z"),
  cancelAtPeriodEnd: false,
  earnedForMonth: null,
  ...over,
});

const NOW = new Date("2026-01-15T10:00:00Z");
const pro = entitlementOf(proRow(), NOW);
const free = freeEntitlement();

/* -------------------------------------------------------------------------- */
/* 1 — past papers                                                            */
/* -------------------------------------------------------------------------- */

describe("past papers", () => {
  it("shows a free tutor a preview, and not an empty library", () => {
    // Not zero on purpose: a locked door with nothing behind it converts
    // nobody, because a tutor cannot value what they cannot see.
    expect(paperAllowance(free)).toBe(FREE.limits.paperPreview);
    expect(paperAllowance(free)).toBeGreaterThan(0);
  });

  it("slices the catalogue to the allowance, and leaves Pro whole", () => {
    const catalogue = Array.from({ length: 40 }, (_, index) => `q${index}`);

    expect(catalogue.slice(0, paperAllowance(free))).toHaveLength(FREE.limits.paperPreview);
    // Infinity, so the caller slices without branching.
    expect(catalogue.slice(0, paperAllowance(pro))).toHaveLength(40);
  });

  it("never gives a free tutor a markscheme", () => {
    expect(maySeeMarkscheme(free)).toBe(false);
    expect(maySeeMarkscheme(pro)).toBe(true);
  });

  it("takes the markscheme back when the paid period has ended", () => {
    const lapsed = entitlementOf(proRow({ currentPeriodEnd: new Date("2026-01-01T00:00:00Z") }), NOW);
    expect(lapsed.plan).toBe("free");
    expect(maySeeMarkscheme(lapsed)).toBe(false);
  });

  it("keeps the markscheme through a failed renewal, mid-lesson", () => {
    // past_due with time left is still Pro. A card that expired must not take
    // a tutor's answers away in front of a class.
    const grace = entitlementOf(proRow({ status: "past_due" }), NOW);
    expect(maySeeMarkscheme(grace)).toBe(true);
    expect(grace.inGrace).toBe(true);
  });

  it("falls to free for a row nobody recognises", () => {
    const nonsense = entitlementOf(proRow({ plan: "enterprise" }), NOW);
    expect(nonsense.plan).toBe("free");
    expect(maySeeMarkscheme(nonsense)).toBe(false);
  });

  it("checks the plan before the markscheme is ever read", () => {
    const source = read(PAPER_ACTIONS);

    for (const action of ["loadMarkschemeAction", "releaseMarkschemeAction"]) {
      const body = fnBody(source, action);
      const gate = body.indexOf("maySeeMarkscheme(");
      const loadAt = body.indexOf("catalogue.markscheme(");

      expect(gate, `${action} has no markscheme gate`).toBeGreaterThan(-1);
      expect(loadAt, `${action} no longer reads a markscheme`).toBeGreaterThan(-1);
      // The whole point: the bytes are not loaded and then withheld, they are
      // not loaded. Rendering them hidden in the client is not withholding.
      expect(gate, `${action} loads the markscheme before checking the plan`).toBeLessThan(loadAt);
    }
  });

  it("limits the question list on the server, not in the client", () => {
    const source = read(PAPER_ACTIONS);

    // One slice, used by both entry points. Ids are sequential (`phy-hl-01`),
    // so a limit the list obeys and the open does not is decoration.
    expect(fnBody(source, "previewFor")).toContain("paperAllowance(");
    expect(fnBody(source, "listPaperQuestionsAction")).toContain("previewFor(");
    expect(fnBody(source, "openPaperAction")).toContain("previewFor(");
  });

  it("will not board a question from outside the allowance, and reads nothing to refuse it", () => {
    const body = fnBody(read(PAPER_ACTIONS), "openPaperAction");
    const gate = body.indexOf("previewFor(");
    const loadAt = body.indexOf("catalogue.question(");

    expect(gate).toBeGreaterThan(-1);
    expect(loadAt).toBeGreaterThan(-1);
    expect(gate, "the question is fetched before the allowance is checked").toBeLessThan(loadAt);

    // It is the allowance, NOT the markscheme gate: a free tutor must still be
    // able to teach from the preview they can see.
    expect(body).not.toContain("maySeeMarkscheme");
  });
});

/* -------------------------------------------------------------------------- */
/* 2 — templates and resources: the ceiling stops the NEXT one                */
/* -------------------------------------------------------------------------- */

describe("library limits", () => {
  it("counts up to the free ceiling and then refuses", () => {
    const limit = FREE.limits.templates ?? 0;

    for (let used = 0; used < limit; used += 1) {
      expect(withinLimit(free, "templates", used).allowed, `${used} of ${limit}`).toBe(true);
    }
    expect(withinLimit(free, "templates", limit).allowed).toBe(false);
  });

  it("names the number and the price, so the refusal says how to unstick itself", () => {
    const refused = withinLimit(free, "templates", FREE.limits.templates ?? 0);

    expect(refused.message).toContain(String(FREE.limits.templates));
    expect(refused.message).toContain(String(PRICE.half.amount));
    expect(refused.message.length).toBeGreaterThan(40);
  });

  it("refuses resources at their own ceiling, not the templates one", () => {
    const limit = FREE.limits.resources ?? 0;

    expect(withinLimit(free, "resources", limit - 1).allowed).toBe(true);
    expect(withinLimit(free, "resources", limit).allowed).toBe(false);
    expect(limit).not.toBe(FREE.limits.templates);
  });

  it("never refuses Pro, at any count", () => {
    expect(withinLimit(pro, "templates", 10_000).allowed).toBe(true);
    expect(withinLimit(pro, "resources", 10_000).allowed).toBe(true);
    expect(PRO.limits.templates).toBeNull();
    expect(PRO.limits.resources).toBeNull();
  });

  it("still reports a tutor who is already over the limit as over it, and nothing more", () => {
    // A tutor who was on Pro, saved nine plans and lapsed. The answer is
    // "no room for a tenth" — there is no field here by which anything could
    // decide to remove the other nine.
    const over = withinLimit(free, "templates", 9);

    expect(over.allowed).toBe(false);
    expect(over.used).toBe(9);
    expect(over.limit).toBe(FREE.limits.templates);
  });

  it("checks the ceiling between the edit branch and the create — never above both", () => {
    const source = read(LIBRARY_ACTIONS);

    for (const [action, model] of [
      ["saveTemplateAction", "lessonTemplate"],
      ["saveResourceAction", "tutorResource"],
    ] as const) {
      const body = fnBody(source, action);
      const edit = body.indexOf(`${model}.updateMany`);
      const check = body.indexOf("withinLimit(");
      const create = body.indexOf(`${model}.create`);

      expect(edit, `${action} no longer has an edit branch`).toBeGreaterThan(-1);
      expect(check, `${action} does not check the limit at all`).toBeGreaterThan(-1);
      expect(create, `${action} no longer creates anything`).toBeGreaterThan(-1);

      // Above the edit branch, this check would refuse a downgraded tutor
      // fixing a typo in work they already own. That is the single worst thing
      // this feature could do, so it is asserted rather than remembered.
      expect(check, `${action} checks the plan before the edit branch`).toBeGreaterThan(edit);
      expect(check, `${action} creates before it checks`).toBeLessThan(create);
    }
  });

  it("returns the edit before the ceiling is reached", () => {
    // Order alone is not enough: the edit branch has to RETURN, or an edit
    // would fall through into the create path's check.
    const body = fnBody(read(LIBRARY_ACTIONS), "saveTemplateAction");
    const editBranch = body.slice(body.indexOf("if (input.id)"), body.indexOf("withinLimit("));

    expect(editBranch).toContain("return { ok: true");
    expect(editBranch).toContain("return { ok: false");
  });

  it("counts only the rows a tutor still keeps", () => {
    // Retired rows do not consume the quota: retiring one is how a tutor on
    // the free plan makes room, and a limit that counted the dead would mean
    // their library silently fills up for ever.
    //
    // Both counts come from the shared loader, so there is one answer to
    // "what counts" rather than one per call site.
    const source = code(read(LIBRARY_ACTIONS));
    expect(source).toContain("countTemplates(scope)");
    expect(source).toContain("countResources(scope)");

    const loader = code(read(SUBSCRIPTION_DATA));
    expect(loader.match(/isActive: true/g) ?? []).toHaveLength(2);
  });

  it("deletes nothing a tutor owns, at any plan", () => {
    const source = code(read(LIBRARY_ACTIONS));

    // `resourceLink.deleteMany` is allowed — that detaches a resource from a
    // class. The resource and the plan themselves are only ever deactivated.
    expect(source).not.toContain("lessonTemplate.delete");
    expect(source).not.toContain("tutorResource.delete");
  });

  it("keeps retiring, attaching, detaching and reusing free of the plan", () => {
    const source = read(LIBRARY_ACTIONS);

    for (const action of [
      "retireTemplateAction",
      "noteTemplateUsedAction",
      "retireResourceAction",
      "attachResourceAction",
      "detachResourceAction",
    ]) {
      expect(gateWordsIn(fnBody(source, action)), `${action} is behind the plan`).toEqual([]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3 — breakouts: opening is Pro, coming back is not                          */
/* -------------------------------------------------------------------------- */

describe("breakouts", () => {
  it("is a Pro feature to open", () => {
    expect(hasFeature(free, "breakout-rooms")).toBe(false);
    expect(hasFeature(pro, "breakout-rooms")).toBe(true);
  });

  it("gates opening, before the roster is read or a provider room exists", () => {
    const body = fnBody(read(OPS_ACTIONS), "openBreakoutsAction");
    const gate = body.indexOf('hasFeature(await planOf(), "breakout-rooms")');

    expect(gate).toBeGreaterThan(-1);
    expect(gate, "the gate runs after the roster read").toBeLessThan(body.indexOf("studioParticipant.findMany"));
    expect(gate, "the gate runs after a provider room is created").toBeLessThan(body.indexOf("ensureRoom"));
  });

  it("NEVER gates the recall — a lapsed plan must not strand children in a side room", () => {
    expect(gateWordsIn(fnBody(read(OPS_ACTIONS), "recallBreakoutsAction"))).toEqual([]);
  });

  it("never gates joining or reading the split either", () => {
    // A tutor hops between groups through `joinBreakoutAction`. Gating it
    // would lock out a tutor whose plan lapsed after they opened the split —
    // their class is in the side rooms and they cannot follow.
    const source = read(OPS_ACTIONS);

    expect(gateWordsIn(fnBody(source, "joinBreakoutAction"))).toEqual([]);
    expect(gateWordsIn(fnBody(source, "breakoutStateAction"))).toEqual([]);
  });

  it("never gates the private ops channel", () => {
    const source = read(OPS_ACTIONS);

    expect(gateWordsIn(fnBody(source, "sendWhisperAction"))).toEqual([]);
    expect(gateWordsIn(fnBody(source, "readWhispersAction"))).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 4 — the negative: everything that moves money stays free                   */
/* -------------------------------------------------------------------------- */

describe("free forever", () => {
  /**
   * The surfaces that must never hold a gate, with the functions whose names
   * are load-bearing here. `fnBody` throws on a rename, so a refactor cannot
   * turn these into assertions about nothing.
   */
  const FREE_SURFACES: readonly { file: string; actions: readonly string[] }[] = [
    {
      file: "src/app/(dashboard)/tutor/_lib/t3-actions.ts",
      actions: [
        "markAttendanceAction",
        "markGroupAttendanceAction",
        "saveLessonNoteAction",
        "sendParentReportAction",
        "draftParentReportAction",
      ],
    },
    {
      file: "src/app/(dashboard)/studio/[sessionId]/note-actions.ts",
      actions: ["saveRoomNoteAction", "confirmAttendanceAction", "saveRecapAction"],
    },
    { file: "src/lib/studio/join.ts", actions: ["joinStudio"] },
    { file: "src/app/(dashboard)/studio/[sessionId]/poll-actions.ts", actions: [] },
    { file: "src/app/(dashboard)/studio/[sessionId]/pages-actions.ts", actions: [] },
    { file: "src/app/(dashboard)/studio/[sessionId]/lobby-actions.ts", actions: [] },
    { file: "src/app/(dashboard)/tutor/_lib/t4-actions.ts", actions: [] },
  ];

  for (const surface of FREE_SURFACES) {
    it(`${surface.file} holds no entitlement check`, () => {
      const source = read(surface.file);

      // The named actions still exist — otherwise the assertion below passes
      // because there is nothing left to gate.
      for (const action of surface.actions) fnBody(source, action);

      expect(gateWordsIn(code(source))).toEqual([]);
      // Not even imported. A module that cannot see the plan cannot check it.
      expect(source).not.toContain("tutor/subscription");
      expect(source).not.toContain("subscription-data");
    });
  }

  it("gates five things and no more", () => {
    // A tripwire, not a tautology: a sixth feature means somebody is gating a
    // new surface, and that decision has to be argued here first.
    expect([...PRO.features].sort()).toEqual([
      "breakout-rooms",
      "ia-ee-document",
      "past-papers",
      "unlimited-resources",
      "unlimited-templates",
    ]);
    expect(FREE.features).toEqual([]);
  });

  it("says the same sentence about every gate", () => {
    for (const feature of PRO.features) {
      const line = upgradeLine(feature);

      expect(line).toContain("Teacher Pro");
      expect(line).toContain(String(PRICE.half.amount));
      expect(line).toContain(PRICE.half.label);
      // No monthly plan exists; the per-month figure is the three-year term's.
      expect(line).not.toContain("a month for");
    }
  });
});
