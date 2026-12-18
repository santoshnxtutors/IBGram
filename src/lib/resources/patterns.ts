/**
 * Past-paper patterns: the structures MYP on-screen exam items are built on,
 * by subject. A question names one in `pattern`; students can practise one
 * pattern at a time. A pattern is a shape (command terms, mark size, layout),
 * never a copy of an IB question: IB papers are copyright.
 * The catalogue with notes: PATTERNS.md, kept with the content (not in the repo).
 */

export type Pattern = { id: string; name: string; task: 1 | 2 | 3; criteria: string; marks: string; shape: string };

export const PATTERNS: Record<string, Pattern[]> = {
  // DP maths (AA and AI): `task` is the paper the shape is most typical of (1, 2 or 3); criteria are AO1–AO6.
  "DP Mathematics": [
    { id: "d-short-direct", name: "Short direct question", task: 1, criteria: "AO1+AO2", marks: "4–7", shape: "Section A: one or two linked steps, exact or 3 s.f. answer" },
    { id: "d-show-that", name: "\"Show that\" then use it", task: 1, criteria: "AO3+AO5", marks: "3–6", shape: "given result shown line by line, then used in the next part" },
    { id: "d-hence-chain", name: "Hence chain", task: 1, criteria: "AO2+AO3", marks: "12–18", shape: "Section B: each part feeds the next; \"hence\" or \"hence or otherwise\"" },
    { id: "d-reverse-find", name: "Find the unknown", task: 1, criteria: "AO2", marks: "4–7", shape: "work backwards to a parameter from given conditions" },
    { id: "d-unfamiliar-link", name: "Two topics, unfamiliar set-up", task: 2, criteria: "AO2+AO5", marks: "6–9", shape: "joins two syllabus areas in a setting the student has not met" },
    { id: "d-gdc-solve", name: "Technology solve", task: 2, criteria: "AO4+AO1", marks: "4–7", shape: "GDC graph, solve, regression or distribution, with method shown" },
    { id: "d-model-context", name: "Model a real situation", task: 2, criteria: "AO2+AO3+AO4", marks: "6–14", shape: "build or fit a model, use it, state its limits" },
    { id: "d-interpret-result", name: "Interpret the answer", task: 2, criteria: "AO3", marks: "2–4", shape: "say what a value means in context, or whether it is valid" },
    { id: "d-stats-test", name: "Test and conclude", task: 2, criteria: "AO1+AO3+AO4", marks: "5–9", shape: "hypotheses, p-value or critical value, conclusion in context" },
    { id: "d-network-algo", name: "Run a graph algorithm", task: 2, criteria: "AO1+AO2", marks: "4–8", shape: "Kruskal, Prim, Chinese postman, nearest neighbour or deleted vertex, with order of work" },
    { id: "d-proof", name: "Prove it", task: 1, criteria: "AO5+AO3", marks: "5–8", shape: "induction, contradiction or counterexample, every step justified" },
    { id: "d-error-spot", name: "Find the mistake", task: 1, criteria: "AO3+AO5", marks: "2–4", shape: "a named student's working with one realistic error; find and fix it" },
    { id: "d-p3-investigation", name: "Paper 3 investigation", task: 3, criteria: "AO5+AO6", marks: "25–30", shape: "guided cases, conjecture, generalise, prove, extend" },
    { id: "d-p3-modelling", name: "Paper 3 extended model", task: 3, criteria: "AO2+AO4+AO6", marks: "25–30", shape: "long modelling problem: build, refine, compare, evaluate" },
  ],
  Mathematics: [
    { id: "m-quickfire", name: "Quick-fire skill check", task: 1, criteria: "A", marks: "1–2", shape: "one skill, exact or 3 s.f. answer, often mcq or drag-match" },
    { id: "m-show-that", name: "\"Show that\" exact result", task: 1, criteria: "A+C", marks: "2–4", shape: "given result; marks for every line; surds, logs, fractions" },
    { id: "m-solve-justify", name: "Solve and justify", task: 1, criteria: "A+C", marks: "3–5", shape: "solve, then justify the number of solutions or reject one" },
    { id: "m-multi-step", name: "Multi-step unfamiliar", task: 1, criteria: "A", marks: "4–6", shape: "two topics joined (e.g. coordinate geometry + quadratics)" },
    { id: "m-error-fix", name: "Find the mistake", task: 1, criteria: "A+C", marks: "2–4", shape: "a named student's working with one realistic error" },
    { id: "m-diagram", name: "Read and use a diagram", task: 1, criteria: "A", marks: "3–5", shape: "geometry/trig figure, circle theorems, vectors, 3D shapes" },
    { id: "m-stats-read", name: "Read a statistical display", task: 1, criteria: "A+C", marks: "3–5", shape: "box plot / cumulative frequency / scatter: read, compare, comment" },
    { id: "m-pattern-table", name: "Pattern investigation", task: 2, criteria: "B+C", marks: "10–20", shape: "complete table → describe pattern → general rule → test → verify/prove" },
    { id: "m-pattern-extend", name: "Extend the investigation", task: 2, criteria: "B+C", marks: "6–10", shape: "a second case/dimension of the same pattern; compare rules" },
    { id: "m-conjecture-test", name: "Test a conjecture", task: 2, criteria: "B+C", marks: "4–8", shape: "test a claim, find a counter-example, refine it" },
    { id: "m-proof", name: "Prove the general rule", task: 2, criteria: "B+C", marks: "3–5", shape: "algebraic proof of a found rule, with clear notation" },
    { id: "m-model-choose", name: "Choose a model", task: 3, criteria: "D+C", marks: "6–10", shape: "real data → choose linear/quadratic/exponential → use it" },
    { id: "m-model-evaluate", name: "Is the model reasonable?", task: 3, criteria: "D+C", marks: "3–6", shape: "limits, accuracy, assumptions, real-life sense; extended writing" },
    { id: "m-optimise", name: "Real-life optimisation", task: 3, criteria: "D", marks: "4–8", shape: "cost/area/volume/time, best value from algebra or a table" },
    { id: "m-finance", name: "Money decisions", task: 3, criteria: "D+C", marks: "4–8", shape: "compound interest, depreciation, plans compared, recommendation" },
    { id: "m-measure", name: "Real-life measurement", task: 3, criteria: "D", marks: "4–8", shape: "bearings, heights, areas/volumes of real objects, units" },
  ],
  Biology: [
    { id: "b-label-recall", name: "Label and state", task: 1, criteria: "A", marks: "1–3", shape: "diagram labels, functions, definitions" },
    { id: "b-explain-process", name: "Explain a process", task: 1, criteria: "A", marks: "3–6", shape: "sequence of steps (digestion, gas exchange, mitosis…)" },
    { id: "b-apply-unfamiliar", name: "Apply to an unfamiliar case", task: 1, criteria: "A", marks: "3–5", shape: "known idea in a new organism/situation" },
    { id: "b-data-interpret", name: "Interpret data", task: 1, criteria: "A+C", marks: "3–6", shape: "table/graph: trend, calculation, explanation" },
    { id: "b-genetics-cross", name: "Genetic cross", task: 1, criteria: "A", marks: "3–5", shape: "Punnett square, ratios, probability, pedigree" },
    { id: "b-hypothesis", name: "Write a hypothesis", task: 2, criteria: "B", marks: "2–4", shape: "testable prediction with a scientific reason" },
    { id: "b-variables", name: "Identify variables", task: 2, criteria: "B", marks: "2–4", shape: "independent, dependent, controlled and how to control" },
    { id: "b-design-method", name: "Design a method", task: 2, criteria: "B", marks: "4–8", shape: "equipment, steps, repeats, range, safety" },
    { id: "b-sim-data", name: "Collect data from a simulation", task: 2, criteria: "B+C", marks: "4–8", shape: "choose settings, record results in a table" },
    { id: "b-graph-conclude", name: "Plot and conclude", task: 2, criteria: "C", marks: "4–8", shape: "graph, describe trend, conclusion against the hypothesis" },
    { id: "b-evaluate-method", name: "Evaluate and improve", task: 2, criteria: "C", marks: "3–6", shape: "reliability, validity, anomalies, improvements" },
    { id: "b-issue-evaluate", name: "Evaluate a real-world solution", task: 3, criteria: "D", marks: "6–12", shape: "extended writing: science, benefits, drawbacks, a justified view" },
    { id: "b-ethics-impact", name: "Impacts and ethics", task: 3, criteria: "D", marks: "4–8", shape: "social, economic, environmental, ethical sides" },
  ],
  Chemistry: [
    { id: "c-recall-structure", name: "Atoms, ions and structure", task: 1, criteria: "A", marks: "1–4", shape: "particles, electron arrangement, isotopes, bonding diagrams" },
    { id: "c-periodic-trend", name: "Periodic table trends", task: 1, criteria: "A", marks: "2–5", shape: "predict and explain group/period trends" },
    { id: "c-equation-write", name: "Write and balance an equation", task: 1, criteria: "A", marks: "2–4", shape: "word → symbol equation, state symbols, ionic equations" },
    { id: "c-mole-calc", name: "Mole calculation", task: 1, criteria: "A", marks: "3–6", shape: "moles, mass, concentration, gas volume, yield, 3 s.f." },
    { id: "c-explain-property", name: "Explain a property", task: 1, criteria: "A", marks: "3–5", shape: "structure and bonding → melting point, conductivity…" },
    { id: "c-data-interpret", name: "Interpret reaction data", task: 1, criteria: "A+C", marks: "3–6", shape: "rates, energy, titration tables and graphs" },
    { id: "c-hypothesis", name: "Write a hypothesis", task: 2, criteria: "B", marks: "2–4", shape: "testable prediction with a particle-theory reason" },
    { id: "c-variables", name: "Identify variables", task: 2, criteria: "B", marks: "2–4", shape: "concentration, temperature, surface area…" },
    { id: "c-design-method", name: "Design a method", task: 2, criteria: "B", marks: "4–8", shape: "apparatus, measurements, repeats, safety and hazards" },
    { id: "c-sim-data", name: "Collect data from a simulation", task: 2, criteria: "B+C", marks: "4–8", shape: "virtual lab, record and process results" },
    { id: "c-graph-conclude", name: "Plot and conclude", task: 2, criteria: "C", marks: "4–8", shape: "graph, gradient/rate, conclusion" },
    { id: "c-evaluate-method", name: "Evaluate and improve", task: 2, criteria: "C", marks: "3–6", shape: "errors, heat loss, gas escape, improvements" },
    { id: "c-issue-evaluate", name: "Evaluate a real-world solution", task: 3, criteria: "D", marks: "6–12", shape: "fuels, plastics, water, materials; extended writing" },
    { id: "c-ethics-impact", name: "Impacts and ethics", task: 3, criteria: "D", marks: "4–8", shape: "environmental, economic, social sides of chemistry" },
  ],
  Physics: [
    { id: "p-recall-define", name: "State and define", task: 1, criteria: "A", marks: "1–3", shape: "quantities, units, laws, diagrams" },
    { id: "p-calc-formula", name: "One-formula calculation", task: 1, criteria: "A", marks: "2–3", shape: "rearrange, substitute, unit, 3 s.f." },
    { id: "p-multi-step", name: "Multi-step calculation", task: 1, criteria: "A", marks: "4–6", shape: "two or more equations linked" },
    { id: "p-explain-phenomenon", name: "Explain a phenomenon", task: 1, criteria: "A", marks: "3–5", shape: "forces, waves, circuits, particles" },
    { id: "p-graph-read", name: "Read a graph", task: 1, criteria: "A+C", marks: "3–6", shape: "gradient and area meaning (v–t, I–V, decay)" },
    { id: "p-circuit", name: "Circuit reasoning", task: 1, criteria: "A", marks: "3–5", shape: "series/parallel, readings, draw a circuit" },
    { id: "p-hypothesis", name: "Write a hypothesis", task: 2, criteria: "B", marks: "2–4", shape: "testable prediction with a physics reason" },
    { id: "p-variables", name: "Identify variables", task: 2, criteria: "B", marks: "2–4", shape: "which to change, measure and keep the same" },
    { id: "p-design-method", name: "Design a method", task: 2, criteria: "B", marks: "4–8", shape: "apparatus, measurement, repeats, range, safety" },
    { id: "p-sim-data", name: "Collect data from a simulation", task: 2, criteria: "B+C", marks: "4–8", shape: "choose values, record, process" },
    { id: "p-graph-conclude", name: "Plot, find the gradient, conclude", task: 2, criteria: "C", marks: "4–8", shape: "straight-line relationships, gradient meaning" },
    { id: "p-evaluate-method", name: "Evaluate and improve", task: 2, criteria: "C", marks: "3–6", shape: "uncertainty, systematic and random error, improvements" },
    { id: "p-issue-evaluate", name: "Evaluate a real-world solution", task: 3, criteria: "D", marks: "6–12", shape: "energy, transport, safety, space; extended writing" },
    { id: "p-ethics-impact", name: "Impacts and ethics", task: 3, criteria: "D", marks: "4–8", shape: "economic, environmental and social sides of technology" },
  ],
};

const BY_ID = new Map(Object.values(PATTERNS).flat().map((p) => [p.id, p]));

export function isPattern(id: string): boolean {
  return BY_ID.has(id);
}

export function patternOf(id: string | null | undefined): Pattern | null {
  return (id && BY_ID.get(id)) || null;
}

/** The patterns for a product's subject ("Mathematics", "Biology"…), or none. */
export function patternsFor(subject: string | null | undefined): Pattern[] {
  return (subject && PATTERNS[subject]) || [];
}
