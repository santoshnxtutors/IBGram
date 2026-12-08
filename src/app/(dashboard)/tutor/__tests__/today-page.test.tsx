// @vitest-environment node
import { expect, it, vi } from "vitest";

/**
 * `/tutor` loads its three panels on the server, together.
 *
 * They were three server actions called from the client, which Next runs one
 * at a time, each repeating the auth round trip. Here every loader is held
 * until all three have started, so a page that awaited them one after another
 * never finishes and the test times out.
 */
const h = vi.hoisted(() => {
  const started: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = (name: string, settle: () => unknown) => async () => {
    started.push(name);
    if (started.length === 3) release();
    await gate;
    return settle();
  };
  return { started, held };
});

vi.mock("../TutorToday", () => ({ TutorToday: () => null }));
vi.mock("../_lib/t1-actions", () => ({
  loadPayStrip: h.held("pay", () => {
    throw new Error("payout table not reachable");
  }),
}));
vi.mock("../_lib/t5-actions", () => ({
  loadStandingPanel: h.held("standing", () => [{ id: "quality", kind: "band", label: "Quality", band: 5 }]),
}));
vi.mock("../_lib/t3-actions", () => ({
  loadTodayClasses: h.held("classes", () => ({
    tutor: true,
    pending: false,
    zone: "Asia/Kolkata",
    today: "2026-12-01",
    classes: [],
    weekCount: 4,
    studentCount: 2,
  })),
}));
vi.mock("../_lib/t3-today", () => ({
  loadTodayWork: h.held("work", () => ({ supply: [], blocked: null, needsYou: [{ key: "notes", label: "lesson note to write", count: 1, href: "/tutor/notes" }] })),
}));

const { default: TutorTodayPage } = await import("../page");

it("runs the loaders together, and a failed one renders as unknown", async () => {
  const element = await TutorTodayPage();

  // Four now: the work supply and needs-you list (t3-today) joined the three.
  expect([...h.started].sort()).toEqual(["classes", "pay", "standing", "work"]);
  expect(element.props).toMatchObject({
    pay: null,
    standingLive: [{ id: "quality", band: 5 }],
    classes: { weekCount: 4, studentCount: 2 },
    work: { needsYou: [{ key: "notes", count: 1 }] },
  });
}, 5_000);
