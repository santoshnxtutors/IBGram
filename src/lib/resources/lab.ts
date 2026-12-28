import { readThing, type ViewName, VIEWS } from "./space";

/** A maths lab picture inside a note: which tool, where it starts, and what to try. */
export type Lab = { task: string } & (
  | { tool: "space"; rows: string[]; view?: ViewName; values?: Record<string, number> }
  | { tool: "circle"; angle?: number }
  | { tool: "complex"; op?: "add" | "multiply" | "powers" | "roots" }
);

export function labErrors(lab: Lab): string[] {
  const out: string[] = [];
  if (typeof lab.task !== "string" || !lab.task.trim()) out.push("lab needs a task");
  if (!["space", "circle", "complex"].includes(lab.tool)) return [...out, `lab: no tool "${lab.tool}"`];
  if (lab.tool === "complex" && lab.op && !["add", "multiply", "powers", "roots"].includes(lab.op)) out.push(`lab: no operation "${lab.op}"`);
  if (lab.tool === "circle" && lab.angle !== undefined && !(Math.abs(lab.angle) <= 360)) out.push("lab: the angle goes from -360 to 360");
  if (lab.tool !== "space") return out;
  if (!lab.rows?.length || lab.rows.length > 6) out.push("lab: 1 to 6 rows");
  if (lab.view && !(lab.view in VIEWS)) out.push(`lab: no view "${lab.view}"`);
  for (const r of lab.rows ?? []) {
    const letters = readThing(r, {})?.letters ?? [];
    const res = readThing(r, { ...Object.fromEntries(letters.map((l) => [l, 1])), ...lab.values });
    if (!res || "error" in res) out.push(`lab row "${r}": ${res?.error ?? "is empty"}`);
  }
  return out;
}
