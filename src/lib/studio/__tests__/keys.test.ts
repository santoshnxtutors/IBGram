// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { isField, roomKey } from "../keys";

/** Press a key on an element and say what the room heard. */
function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}): string | null {
  let heard: string | null = null;
  const listen = (event: KeyboardEvent) => {
    heard = roomKey(event);
  };
  window.addEventListener("keydown", listen);
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  window.removeEventListener("keydown", listen);
  return heard;
}

function add(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.querySelector("[data-here]") as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("isField", () => {
  it("is anywhere somebody types, and nowhere else", () => {
    for (const tag of ["input", "textarea", "select"]) expect(isField(add(`<${tag} data-here></${tag}>`))).toBe(true);
    for (const tag of ["button", "div", "a"]) expect(isField(add(`<${tag} data-here></${tag}>`))).toBe(false);
    for (const target of [null, window, document]) expect(isField(target)).toBe(false);
  });
});

describe("roomKey", () => {
  it("is the key, whatever its case, when nothing else wants it", () => {
    expect(press(document.body, "M")).toBe("m");
    expect(press(document.body, "a")).toBe("a");
  });

  it.each(["input", "textarea", "select"])("is nothing while typing in a %s", (tag) => {
    expect(press(add(`<${tag} data-here></${tag}>`), "m")).toBeNull();
  });

  it("is nothing for a browser shortcut, or a key a panel already answered", () => {
    expect(press(document.body, "c", { ctrlKey: true })).toBeNull();
    const taken = (event: Event) => event.preventDefault();
    window.addEventListener("keydown", taken, true);
    expect(press(document.body, "c")).toBeNull();
    window.removeEventListener("keydown", taken, true);
  });

  it("leaves the board's tool keys to the board when its own buttons have focus, and not a view-only board's", () => {
    const button = add('<div class="studio-board-frame"><button data-here></button><div class="excalidraw"></div></div>');
    expect(press(button, "a")).toBeNull();
    expect(press(button, "m")).toBe("m");
    const watching = add(
      '<div class="studio-board-frame"><button data-here></button><div class="excalidraw excalidraw--view-mode"></div></div>',
    );
    expect(press(watching, "a")).toBe("a");
  });

  it("leaves the drawing board its tool keys, and only those", () => {
    const canvas = add('<div class="excalidraw"><div data-here></div></div>');
    // Arrow admitted whoever was waiting, rectangle showed a poll's answers,
    // S opened the screen-share picker.
    for (const key of ["a", "r", "s", "v", "l", "1", "5"]) expect(press(canvas, key)).toBeNull();
    for (const key of ["m", "c", "n", "w"]) expect(press(canvas, key)).toBe(key);
  });

  it("keeps every shortcut for somebody whose board is view-only", () => {
    const canvas = add('<div class="excalidraw excalidraw--view-mode"><div data-here></div></div>');
    expect(press(canvas, "d")).toBe("d");
    expect(press(canvas, "1")).toBe("1");
  });
});
