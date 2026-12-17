import { vi } from "vitest";

/** What one paint of a laser canvas put on it. */
export type Painted = {
  dots: { x: number; y: number; colour: string }[];
  names: string[];
  lines: { from: [number, number]; to: [number, number]; colour: string; width: number }[];
};

/**
 * jsdom has no canvas: a 2D context per canvas that keeps what each paint
 * drew, a paint being everything after the `clearRect` it starts with.
 */
export function fakePaint() {
  const byCanvas = new Map<HTMLCanvasElement, Painted[]>();
  const contextFor = (paints: Painted[]) => {
    const now = () => paints.at(-1)!;
    let from: [number, number] = [0, 0];
    return {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      font: "",
      setTransform() {},
      clearRect() {
        paints.push({ dots: [], names: [], lines: [] });
      },
      beginPath() {},
      moveTo(x: number, y: number) {
        from = [x, y];
      },
      lineTo(x: number, y: number) {
        now().lines.push({ from, to: [x, y], colour: this.strokeStyle, width: this.lineWidth });
      },
      stroke() {},
      arc(x: number, y: number) {
        now().dots.push({ x, y, colour: this.fillStyle });
      },
      fill() {},
      strokeText() {},
      fillText(text: string) {
        now().names.push(text);
      },
    };
  };
  const contexts = new Map<HTMLCanvasElement, ReturnType<typeof contextFor>>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) {
      byCanvas.set(this, []);
      contexts.set(this, contextFor(byCanvas.get(this)!));
    }
    return contexts.get(this) as never;
  });
  return {
    /** Every paint of this canvas, oldest first. */
    of: (canvas: Element | null) => byCanvas.get(canvas as HTMLCanvasElement) ?? [],
    /** The last paint of this canvas: what is on it now. */
    now: (canvas: Element | null) => (byCanvas.get(canvas as HTMLCanvasElement) ?? []).at(-1),
  };
}
