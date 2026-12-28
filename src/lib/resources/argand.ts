/** Complex numbers for the maths lab. */
export type C = [number, number];
export const cAdd = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
export const cMul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
export const mod = (a: C) => Math.hypot(a[0], a[1]);
/** −180° < argument ≤ 180° */
export const arg = (a: C) => (Math.atan2(a[1], a[0]) * 180) / Math.PI;
export const polar = (r: number, degrees: number): C => [r * Math.cos((degrees * Math.PI) / 180), r * Math.sin((degrees * Math.PI) / 180)];
/** z, z², … zⁿ. */
export function powers(z: C, n: number): C[] {
  const out: C[] = [z];
  while (out.length < n) out.push(cMul(out[out.length - 1], z));
  return out;
}
/** The n solutions of wⁿ = z, from the one with the smallest turn. */
export const roots = (z: C, n: number): C[] => Array.from({ length: n }, (_, k) => polar(mod(z) ** (1 / n), (arg(z) + 360 * k) / n));

const two = (n: number) => String(Math.round(Math.abs(n) * 100) / 100);
export function sayC([a, b]: C): string {
  const [re, im] = [two(a), two(b)];
  const i = im === "1" ? "i" : `${im}i`;
  if (im === "0") return `${a < 0 && re !== "0" ? "−" : ""}${re}`;
  if (re === "0") return `${b < 0 ? "−" : ""}${i}`;
  return `${a < 0 ? "−" : ""}${re} ${b < 0 ? "−" : "+"} ${i}`;
}
