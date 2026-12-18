import { describe, expect, it } from "vitest";

import { groupByTask, isTaskPaper, taskOf } from "../exam-tasks";
import { profileFor } from "../subjects";

const q = (...criteria: string[]) => ({ parts: criteria.map((criterion) => ({ criterion, marks: 2 })) });

describe("exam tasks", () => {
  it("maths: reads the task from the criteria; C never decides it", () => {
    expect(taskOf(q("A", "C"))).toBe(1);
    expect(taskOf(q("C"))).toBe(1);
    expect(taskOf(q("B", "C"))).toBe(2);
    expect(taskOf(q("D", "C"))).toBe(3);
  });

  it("sciences: D is task 3, B or C alone the investigation, and a named section wins", () => {
    const bio = profileFor("Biology");
    expect(taskOf(q("A"), bio)).toBe(1);
    expect(taskOf(q("A", "C"), bio)).toBe(1);
    expect(taskOf(q("C"), bio)).toBe(2);
    expect(taskOf(q("B", "C"), bio)).toBe(2);
    expect(taskOf(q("D"), bio)).toBe(3);
    expect(taskOf({ ...q("C"), section: "Task 1" }, bio)).toBe(1);
    expect(bio.criteria.B).toBe("Inquiring and designing");
    expect(profileFor("Mathematics").criteria.B).toBe("Investigating patterns");
    expect(profileFor(null).subject).toBe("Mathematics");
  });

  it("groups a paper by task and adds up the marks", () => {
    const groups = groupByTask([q("A"), q("A", "C"), q("B", "C"), q("D")]);
    expect(groups.map((g) => [g.task, g.marks, g.items.map((i) => i.index)])).toEqual([
      [1, 6, [0, 1]],
      [2, 4, [2]],
      [3, 2, [3]],
    ]);
    expect(isTaskPaper(groups)).toBe(true);
  });

  it("does not call a mixed or single-task paper a task paper", () => {
    expect(isTaskPaper(groupByTask([q("A"), q("D"), q("A")]))).toBe(false);
    expect(isTaskPaper(groupByTask([q("A"), q("C")]))).toBe(false);
  });
});
