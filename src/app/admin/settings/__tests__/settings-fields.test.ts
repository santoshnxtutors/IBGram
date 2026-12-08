import { describe, expect, it, vi } from "vitest";

import { SETTINGS_DEFAULTS, SETTINGS_KEYS, groupProblem, type SettingsGroup } from "@/lib/settings/types";

/**
 * The form's only import is the server-action module, and pulling THAT in
 * drags the access gate, the audit spine and Prisma behind it — a module graph
 * this test has no use for and which takes long enough to transform that the
 * suite times out collecting it. Stubbing the action is the whole isolation
 * needed: nothing here calls it.
 */
vi.mock("../../_lib/settings-admin", () => ({ saveSettingsAction: vi.fn() }));

const { SETTINGS_FIELDS } = await import("../SettingsClient");

/**
 * The form and the schema must describe the same object.
 *
 * The field names in `SETTINGS_FIELDS` ARE the keys of the value posted to
 * `saveSettingsAction`, and the schema in `@/lib/settings/types` is what
 * validates it. Nothing at compile time ties the two together — they are a
 * string list on one side and a zod object on the other — so a drifting name
 * fails in two ways that both read as a mystery to whoever hits them:
 *
 *   - **A missing field** posts an object with a key absent. The save is
 *     refused with a message about a field that is not on the screen.
 *   - **A stray field** posts a key the schema strips, so the box the operator
 *     typed into saves nothing at all and the form reports success.
 *
 * The second is the worse of the two, and is exactly the "a surface that looks
 * like it does something" failure the settings page itself warns about.
 */

const GROUPS = Object.keys(SETTINGS_KEYS) as SettingsGroup[];

describe("every group has a form", () => {
  it("and no form describes a group that does not exist", () => {
    expect(Object.keys(SETTINGS_FIELDS).sort()).toEqual([...GROUPS].sort());
  });
});

describe("field names match the stored shape exactly", () => {
  it.each(GROUPS)("%s", (group) => {
    const onForm = (SETTINGS_FIELDS[group] ?? []).map((field) => field.name).sort();
    const inShape = Object.keys(SETTINGS_DEFAULTS[group]).sort();
    expect(onForm).toEqual(inShape);
  });

  it("names nothing twice, which would render two boxes writing one key", () => {
    for (const group of GROUPS) {
      const names = (SETTINGS_FIELDS[group] ?? []).map((field) => field.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe("the defaults a form can fill itself with are valid", () => {
  /**
   * The "Fill with the built-in default" button posts `SETTINGS_DEFAULTS`
   * verbatim. If one of them failed its own schema the button would be a
   * guaranteed error, which is worse than not having it.
   */
  it.each(GROUPS)("%s", (group) => {
    expect(groupProblem(group, SETTINGS_DEFAULTS[group])).toBeNull();
  });
});

describe("no number field advertises a range wider than the schema allows", () => {
  /**
   * The form's `min`/`max` are a convenience, not the gate. The direction that
   * matters is this one: a box that says 0–3650 while the schema stops at 365
   * invites a value, accepts the keystrokes and refuses at the last step.
   *
   * The reverse — a value inside the form's range that the schema still
   * refuses — is NOT asserted, because it can be legitimate: business hours
   * carry a cross-field rule (closing must be after opening), so `endHour: 0`
   * is a perfectly valid hour and an invalid pair.
   */
  it.each(GROUPS)("%s", (group) => {
    for (const field of SETTINGS_FIELDS[group] ?? []) {
      if (field.kind !== "number") continue;
      const base = SETTINGS_DEFAULTS[group] as Record<string, unknown>;
      expect(
        groupProblem(group, { ...base, [field.name]: field.min - 1 }),
        `${group}.${field.name} says its floor is ${field.min}, but the schema accepts less`,
      ).not.toBeNull();
      expect(
        groupProblem(group, { ...base, [field.name]: field.max + 1 }),
        `${group}.${field.name} says its ceiling is ${field.max}, but the schema accepts more`,
      ).not.toBeNull();
    }
  });
});

describe("select options are the ones the schema accepts", () => {
  it.each(GROUPS)("%s", (group) => {
    for (const field of SETTINGS_FIELDS[group] ?? []) {
      if (field.kind !== "select") continue;
      const base = SETTINGS_DEFAULTS[group] as Record<string, unknown>;
      for (const option of field.options) {
        expect(groupProblem(group, { ...base, [field.name]: option.value })).toBeNull();
      }
      expect(groupProblem(group, { ...base, [field.name]: "something-else" })).not.toBeNull();
    }
  });
});

describe("what the page shows", () => {
  /**
   * Every group on the page must be one that exists and has a form; the
   * `seo` group must not be on it. Nothing reads that group, and the reader it
   * would need — a site-wide robots/title fallback — is a switch that can
   * quietly deindex every statically generated page.
   */
  it("shows only real groups with forms, and never the unread SEO defaults", async () => {
    const { SHOWN_GROUPS } = await import("../groups");

    for (const group of SHOWN_GROUPS) {
      expect(GROUPS).toContain(group);
      expect(SETTINGS_FIELDS[group]?.length, `${group} has no fields`).toBeGreaterThan(0);
    }
    expect(SHOWN_GROUPS).not.toContain("seo");
    expect(new Set(SHOWN_GROUPS).size).toBe(SHOWN_GROUPS.length);
  });
});
