/**
 * The revision planner: weeks to the first exam, split into four phases, one
 * task per subject per week. Pure, so it runs in the browser from the paid
 * content the server sent, and is tested on its own.
 */

export type PlannerPhase = { key: string; name: string; share: number; focus: string; tasks: string[] };
export type PlannerSubject = { name: string; programme: string; topics: string[] };
export type PlannerContent = {
  intro?: string;
  phases: PlannerPhase[];
  subjects: PlannerSubject[];
  habits?: string[];
  examWeek?: string[];
};

export type PlanInput = { start: string; exam: string; subjects: string[]; hours: number };
export type PlanItem = { id: string; subject: string; topic: string | null; task: string; minutes: number };
export type PlanWeek = { index: number; start: string; phase: { key: string; name: string; focus: string }; items: PlanItem[] };

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Whole weeks between two dates (YYYY-MM-DD), counted in UTC so a time zone never shifts a week. */
export function weeksBetween(start: string, exam: string): number {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${exam}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.ceil((b - a) / (7 * DAY));
}

/** Largest-remainder split of `total` weeks by share, at least one week per phase when there is room. */
export function splitWeeks(shares: number[], total: number): number[] {
  if (total <= 0 || shares.length === 0) return shares.map(() => 0);
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const exact = shares.map((s) => (s / sum) * total);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((value, i) => ({ i, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  // Every phase gets a week if the plan is long enough to hold them all.
  if (total >= shares.length) {
    for (let i = 0; i < out.length; i += 1) {
      if (out[i] > 0) continue;
      const donor = out.indexOf(Math.max(...out));
      out[donor] -= 1;
      out[i] = 1;
    }
  }
  return out;
}

function fill(template: string, subject: string, topic: string | null): string {
  return template.replaceAll("{subject}", subject).replaceAll("{topic}", topic ?? "your weakest topic");
}

export function buildPlan(content: PlannerContent, input: PlanInput): { weeks: PlanWeek[]; error: string | null } {
  const total = weeksBetween(input.start, input.exam);
  if (total < 1) return { weeks: [], error: "Your first exam needs to be at least a few days from today." };
  if (total > 52) return { weeks: [], error: "Pick an exam date within the next 12 months." };
  const subjects = input.subjects
    .map((name) => content.subjects.find((s) => s.name === name))
    .filter((s): s is PlannerSubject => Boolean(s));
  if (subjects.length === 0) return { weeks: [], error: "Add at least one subject." };
  const hours = Math.min(60, Math.max(1, Math.round(input.hours)));

  // Short runs skip straight to the later phases: two weeks out is not the time to relearn a course.
  const phases = total >= content.phases.length ? content.phases : content.phases.slice(-total);
  const counts = splitWeeks(phases.map((p) => p.share), total);
  const minutes = Math.max(15, Math.round((hours * 60) / subjects.length / 5) * 5);
  const start = Date.parse(`${input.start}T00:00:00Z`);

  const cursor = subjects.map(() => 0);
  const weeks: PlanWeek[] = [];
  let index = 0;
  phases.forEach((phase, p) => {
    for (let n = 0; n < counts[p]; n += 1) {
      const items = subjects.map((subject, s) => {
        const usesTopics = phase.tasks.some((task) => task.includes("{topic}"));
        const topic = usesTopics && subject.topics.length ? subject.topics[cursor[s] % subject.topics.length] : null;
        if (usesTopics) cursor[s] += 1;
        const task = phase.tasks.length ? phase.tasks[(n + s) % phase.tasks.length] : "Revise {topic} in {subject}.";
        return { id: `w${index}-s${s}`, subject: subject.name, topic, task: fill(task, subject.name, topic), minutes };
      });
      weeks.push({ index, start: iso(start + index * 7 * DAY), phase: { key: phase.key, name: phase.name, focus: phase.focus }, items });
      index += 1;
    }
  });
  return { weeks, error: null };
}
