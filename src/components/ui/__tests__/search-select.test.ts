import { describe, expect, it } from "vitest";

import { placeMenu } from "../search-select";

/**
 * The currency menu on the tutor profile opened inside a card with
 * `overflow-hidden` and was sliced through the middle of an option at the
 * card's edge — most of the list unreachable, and nothing in the component
 * itself wrong. These exist so the replacement is checked by arithmetic rather
 * than by opening a dropdown and squinting at it.
 */

const VIEW = { width: 1440, height: 900 };
/** A `w-44` trigger, which is what the profile's currency field uses. */
const trigger = (top: number, left = 1080) => ({ top, bottom: top + 48, left, width: 176 });

describe("where the menu opens", () => {
  it("sits just under the trigger when there is room", () => {
    const at = placeMenu(trigger(200), VIEW);
    expect(at.top).toBe(248 + 8);
    expect(at.bottom).toBeUndefined();
  });

  it("flips above when the trigger is near the bottom", () => {
    // The real failure: a field in the last section of a long form.
    const at = placeMenu(trigger(800), VIEW);
    expect(at.top).toBeUndefined();
    expect(at.bottom).toBe(900 - 800 + 8);
    expect(at.maxHeight).toBe(360);
  });

  it("never grows taller than the cap, and stays below a sticky header", () => {
    // The checkout bug: a flipped menu filled the space above it and ran
    // under the site header, hiding its search box.
    const at = placeMenu(trigger(700), { ...VIEW, topInset: 500 });
    expect(at.bottom).toBeDefined();
    expect(at.maxHeight).toBeLessThanOrEqual(700 - 8 - 12 - 500);
    expect(placeMenu(trigger(800), VIEW).maxHeight).toBeLessThanOrEqual(360);
  });

  it("does not flip for the sake of a few pixels", () => {
    /**
     * A menu that flips whenever the other side is one pixel roomier jumps
     * from below to above as the page scrolls, which is worse than a slightly
     * short list.
     */
    const at = placeMenu(trigger(380), VIEW);
    expect(at.top, "flipped despite comfortable room below").toBeDefined();
  });

  it("never hands back a height that cannot show anything", () => {
    // A trigger pinned to the very bottom still gets a usable menu rather
    // than a 2px sliver or a negative height.
    for (const top of [0, 10, 440, 870, 899]) {
      expect(placeMenu(trigger(top), VIEW).maxHeight).toBeGreaterThanOrEqual(120);
    }
  });
});

describe("how wide it is", () => {
  it("grows past a narrow trigger, because the labels are long", () => {
    // "AED - United Arab Emirates Dirham" on one line is the whole point.
    expect(placeMenu(trigger(200), VIEW).width).toBe(288);
  });

  it("matches a trigger that is already wider", () => {
    expect(placeMenu({ top: 200, bottom: 248, left: 100, width: 420 }, VIEW).width).toBe(420);
  });

  it("stays inside the viewport on a phone", () => {
    const phone = { width: 360, height: 740 };
    const at = placeMenu({ top: 300, bottom: 348, left: 16, width: 328 }, phone);
    expect(at.left).toBeGreaterThanOrEqual(12);
    expect(at.left + at.width).toBeLessThanOrEqual(phone.width - 12);
  });

  it("pulls back a menu that would run off the right edge", () => {
    /**
     * The currency trigger sits in the right-hand column, so a 288px menu
     * left-aligned to it overhangs the window — and an option you cannot see
     * is an option you cannot pick.
     */
    const at = placeMenu(trigger(200, 1300), VIEW);
    expect(at.left + at.width).toBeLessThanOrEqual(VIEW.width - 12);
    expect(at.left).toBeLessThan(1300);
  });

  it("clamps rather than going negative in a window narrower than the menu", () => {
    const tiny = { width: 240, height: 600 };
    const at = placeMenu({ top: 100, bottom: 148, left: 8, width: 200 }, tiny);
    expect(at.left).toBeGreaterThanOrEqual(0);
    expect(at.width).toBeLessThanOrEqual(tiny.width);
  });
});
