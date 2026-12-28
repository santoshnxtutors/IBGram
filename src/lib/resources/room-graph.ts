import { evaluate, parse } from "@/lib/studio/maths";

/** A graph the student moves: `fn` in x and the one-letter `params`, with values read off it. */
export type Play = {
  fn: string;
  /** A second curve, in orange: another line to meet, or the curve before it moved. */
  fn2?: string;
  /** Dots that move with the sliders: each coordinate is an expression in the params. */
  points?: [string, string][];
  params: { name: string; min: number; max: number; step: number; value: number }[];
  xRange: [number, number];
  yRange: [number, number];
  /** "Turning point" · "({h}, {k})": each {…} is an expression in the params. */
  readouts: { label: string; value: string }[];
  /** What to try, in one line. */
  task: string;
};
/** `fn` with each param's value put in its place, for the one-variable parser. */
export function withParams(expr: string, values: Record<string, number>): string {
  return expr.replace(/[a-zA-Z]+/g, (word) => (Object.hasOwn(values, word) ? `(${values[word]})` : word));
}

/** "({h}, {k})" with the params' values: rounded to 2 decimals, a true minus sign, "none" when there is no real value. */
export function readout(template: string, values: Record<string, number>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, expr: string) => {
    const n = evaluate(parse(withParams(expr, values)), 0);
    if (!Number.isFinite(n)) return "none";
    const r = Math.round(n * 100) / 100;
    return String(r === 0 ? 0 : r).replace("-", "−");
  });
}
