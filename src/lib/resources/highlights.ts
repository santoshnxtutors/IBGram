/**
 * A student's highlighter on a question's own words. Colouring everything teaches nothing, so each
 * colour has a job, and one question holds only so many.
 *
 * A highlight is a place in a block's text (the stem, or one part), never the text itself. Pure.
 */

export const HUES = ["key", "given", "care"] as const;
export type Hue = (typeof HUES)[number];
/** `fill` is see-through, so the words stay as dark as they were. The same colours are in resources.css. */
export const HUE_LOOK: Record<Hue, { label: string; fill: string }> = {
  key: { label: "Key word", fill: "rgba(250, 204, 21, 0.42)" },
  given: { label: "Given", fill: "rgba(56, 189, 248, 0.32)" },
  care: { label: "Careful", fill: "rgba(244, 114, 182, 0.34)" },
};

/** `of`: how long the block's text was, so a highlight never lands on other words after a question is edited. */
export type Highlight = { block: string; from: number; to: number; of: number; hue: Hue };
/** The question before its parts. */
export const STEM = "stem";
export const HIGHLIGHTS_MAX = 40;

const isPlace = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 50_000;

/** What a browser or the database held, made safe. */
export function cleanHighlights(input: unknown): Highlight[] {
  if (!Array.isArray(input)) return [];
  return input
    .flatMap((x): Highlight[] => {
      const { block, from, to, of, hue } = (x ?? {}) as Record<string, unknown>;
      const ok = typeof block === "string" && block !== "" && block.length <= 20 && isPlace(from) && isPlace(to) && isPlace(of) && from < to && to <= of && (HUES as readonly unknown[]).includes(hue);
      return ok ? [{ block, from, to, of, hue: hue as Hue }] : [];
    })
    .slice(0, HIGHLIGHTS_MAX);
}

/** Without this stretch: what it covers goes, what it only touches is cut back. */
export function wipe(all: readonly Highlight[], at: Pick<Highlight, "block" | "from" | "to">): Highlight[] {
  return all.flatMap((h) => {
    if (h.block !== at.block || h.to <= at.from || h.from >= at.to) return [h];
    return [
      { ...h, to: at.from },
      { ...h, from: at.to },
    ].filter((x) => x.from < x.to);
  });
}

/** The new colour goes over the old one, and joins its own colour where they meet. */
export function paint(all: readonly Highlight[], next: Highlight): Highlight[] {
  const meets = (h: Highlight) => h.block === next.block && h.of === next.of && h.hue === next.hue && h.from <= next.to && h.to >= next.from;
  const joined = all.filter(meets).reduce((a, h) => ({ ...a, from: Math.min(a.from, h.from), to: Math.max(a.to, h.to) }), next);
  return cleanHighlights([...wipe(all.filter((h) => !meets(h)), next), joined]);
}
