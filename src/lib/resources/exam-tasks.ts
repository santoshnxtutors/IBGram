import { profileFor, taskOf, type ExamTask, type SubjectProfile } from "./subjects";

/**
 * A mock paper laid out as the MYP on-screen exam is: three tasks, in order.
 * Which task a question belongs to comes from subjects.ts (its section, else
 * its criteria, by subject).
 */

export type { ExamTask };
export { taskOf };

type HasParts = { section?: string | null; parts: { criterion: string | null; marks?: number }[] };

export type TaskGroup<Q> = { task: ExamTask; marks: number; items: { question: Q; index: number }[] };

/** The questions grouped by task, in paper order; each keeps its place in the paper. */
export function groupByTask<Q extends HasParts & { marks?: number }>(questions: Q[], profile: SubjectProfile = profileFor(null)): TaskGroup<Q>[] {
  const groups: TaskGroup<Q>[] = [];
  questions.forEach((question, index) => {
    const task = taskOf(question, profile);
    const marks = question.marks ?? question.parts.reduce((sum, p) => sum + (p.marks ?? 0), 0);
    const last = groups.at(-1);
    if (last && last.task === task) {
      last.items.push({ question, index });
      last.marks += marks;
    } else groups.push({ task, marks, items: [{ question, index }] });
  });
  return groups;
}

/** A paper laid out as the real exam is: two or more tasks, each in one block, in order. */
export function isTaskPaper(groups: TaskGroup<unknown>[]): boolean {
  if (groups.length < 2) return false;
  const tasks = groups.map((g) => g.task);
  return new Set(tasks).size === tasks.length && tasks.every((t, i) => i === 0 || t > tasks[i - 1]);
}
