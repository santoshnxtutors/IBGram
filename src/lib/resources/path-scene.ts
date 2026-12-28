import type { Spot } from "./concept-map";

/**
 * The drawing of the 3D concept path: floors stacked like glass shelves, each idea standing on its own floor.
 *
 * The view is a true projection without perspective, so sizes never lie. Room is made before anything is drawn:
 * a column is as wide as its widest name, a floor as deep as its fullest column, and a floor starts above
 * everything that stands on the one below. So no name covers another, or a floor's label, at any angle allowed.
 * Pure: the page and the tests share it.
 */

type XY = { x: number; y: number };
export type Size = { w: number; h: number };
export type Stand = XY & Size & { /** Where it touches its floor. */ foot: XY };
export type Shelf = { floor: number; top: XY[]; front: XY[]; side: XY[]; /** Lines across the floor, one under each column. */ marks: [XY, XY][]; label: XY; slope: number };
export type Scene = { height: number; shelves: Shelf[]; at: Map<string, Stand>; columns: { step: number; x: number }[] };

/** The camera looks down at this angle; only the turn left or right changes. */
const DOWN = Math.sin(0.58);
export const TURN = { start: -0.16, most: 0.34 };

export function pathScene(spots: readonly Spot[], sizes: ReadonlyMap<string, Size>, width: number, turned: number, small = false): Scene {
  // A narrow picture has no room at its sides, so it turns less.
  const turn = small ? turned / 3 : turned;
  const size = (id: string) => sizes.get(id) ?? { w: 80, h: 34 };
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const HEAD = 44;
  const EDGE = small ? 18 : 22;
  const STEM = small ? 7 : 10;
  const PAD = { side: small ? 6 : 22, front: 15, back: 13 };

  // Floors, from the lowest up. `z` runs away from the reader; heights are in pixels of the picture.
  const floors = [...new Set(spots.map((s) => s.floor))].sort((a, b) => a - b);
  let base = 0;
  const plan = floors.map((floor) => {
    const here = spots.filter((s) => s.floor === floor);
    const rows = Math.max(...here.map((s) => Math.abs(s.lane))) * 2;
    const tall = Math.max(...here.map((s) => size(s.id).h));
    const row = tall + 11;
    const depth = PAD.front + rows * row + PAD.back;
    const front = base + EDGE;
    base = front + depth - PAD.back + STEM + tall + 9;
    return { floor, row, front, back: front + depth, middle: front + PAD.front + (rows * row) / 2 };
  });
  // Columns: left to right, each as wide as its widest name; the space left over is shared between them.
  // A deep floor slides sideways as it turns, and needs that much room at each side.
  const slide = (Math.max(...plan.map((f) => f.back - f.front)) / 2) * Math.abs(sin / (DOWN * cos));
  const steps = [...new Set(spots.map((s) => s.step))].sort((a, b) => a - b);
  const wide = steps.map((n) => Math.max(...spots.filter((s) => s.step === n).map((s) => size(s.id).w)));
  const used = wide.reduce((a, b) => a + b, 0) + 2 * (PAD.side + slide) + 16;
  const room = steps.length > 1 ? (width - used) / (steps.length - 1) : Infinity;
  // Turning brings neighbours closer. With too little room for that, the picture turns less instead of covering a name.
  const safe = 8 + Math.max(...wide) * (1 - cos) + Math.max(...plan.map((f) => f.row)) * Math.abs(sin);
  if (room < safe && Math.abs(turned) > 0.01) return pathScene(spots, sizes, width, turned * 0.8, small);
  const between = steps.length > 1 ? Math.max(8, Math.min(small ? 40 : 120, room)) : 0;
  const total = wide.reduce((a, b) => a + b, 0) + between * (steps.length - 1);
  const column = new Map<number, number>();
  let left = -total / 2;
  steps.forEach((n, i) => {
    column.set(n, left + wide[i] / 2);
    left += wide[i] + between;
  });
  const half = total / 2 + PAD.side;

  // Turning lifts one end of every floor by the same amount.
  const lift = half * Math.abs(sin) * DOWN;
  const need = HEAD + base + 2 * lift + 14;
  const height = Math.max(small ? 300 : 380, Math.round(need));
  const ground = height - 14 - lift - (height - need) / 2;

  /** `x` along the floor, `up` in the picture's pixels, `z` pixels of depth as they appear. */
  const draw = (x: number, up: number, z: number): XY => ({ x: width / 2 + x * cos + (z / (DOWN * cos)) * sin, y: ground - up - z + x * sin * DOWN });

  const at = new Map<string, Stand>();
  const shelves = plan.map(({ floor, row, front, back, middle }): Shelf => {
    const near = front - middle;
    const far = back - middle;
    const [fl, fr, br, bl] = [draw(-half, middle, near), draw(half, middle, near), draw(half, middle, far), draw(-half, middle, far)];
    const slope = (sin * DOWN) / cos;
    const down = (p: XY) => ({ x: p.x, y: p.y + EDGE });
    for (const s of spots) if (s.floor === floor) {
      const foot = draw(column.get(s.step)!, middle, -s.lane * row);
      const box = size(s.id);
      at.set(s.id, { ...box, foot, x: foot.x, y: foot.y - STEM - box.h / 2 });
    }
    const ends = sin < 0 ? [fl, bl] : [fr, br];
    return {
      floor,
      top: [fl, fr, br, bl],
      front: [fl, fr, down(fr), down(fl)],
      side: [ends[0], ends[1], down(ends[1]), down(ends[0])],
      marks: steps.map((n) => [draw(column.get(n)!, middle, near), draw(column.get(n)!, middle, far)]),
      // On a phone the lines from the left run close together, so the name goes to the right end.
      label: small ? { x: fr.x - 10, y: fr.y + EDGE / 2 - 10 * slope } : { x: fl.x + 12, y: fl.y + EDGE / 2 + 12 * slope },
      slope,
    };
  });
  return { height, shelves, at, columns: steps.map((n) => ({ step: n, x: width / 2 + column.get(n)! * cos })) };
}

/** The line from one idea to the next: out of the side that faces it, in at the side that faces back. */
export function pathLine(a: Stand, b: Stand, up: boolean): string {
  const p = (v: XY) => `${v.x.toFixed(1)} ${v.y.toFixed(1)}`;
  // Straight up or down, or into the same column: from the top of the lower one to the foot of the higher.
  if (up || Math.abs(a.x - b.x) < (a.w + b.w) / 2) {
    const rise = b.y < a.y;
    const from = { x: a.x, y: a.y + (rise ? -a.h / 2 : a.h / 2) };
    const to = rise ? { x: b.foot.x, y: b.foot.y + 6 } : { x: b.x, y: b.y - b.h / 2 - 5 };
    const bend = Math.max(18, Math.abs(to.y - from.y) * 0.45) * (rise ? -1 : 1);
    return `M${p(from)}C${p({ x: from.x, y: from.y + bend })} ${p({ x: to.x, y: to.y - bend })} ${p(to)}`;
  }
  const way = b.x > a.x ? 1 : -1;
  const from = { x: a.x + (way * a.w) / 2, y: a.y };
  const to = { x: b.x - way * (b.w / 2 + 6), y: b.y };
  const bend = Math.max(14, Math.abs(to.x - from.x) * 0.5) * way;
  return `M${p(from)}C${p({ x: from.x + bend, y: from.y })} ${p({ x: to.x - bend, y: to.y })} ${p(to)}`;
}
