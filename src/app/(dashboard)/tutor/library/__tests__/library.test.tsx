/**
 * The library's plan rows — W1-06, both halves of it.
 *
 * The defect was invisible by design. `usageCount` had exactly one writer,
 * `noteTemplateUsedAction`, and that action had no callers, so every row on
 * /tutor/library read "Not taught yet" for ever — including a plan the tutor
 * had taught from twenty times. `applyTemplate`, the function that composes a
 * lesson note from a plan without leaking the tutor's private notes on it, was
 * equally unreferenced. Nothing failed; the page just told the tutor something
 * untrue about their own work.
 *
 * So the tests here are about WIRING, not about rendering. A typecheck cannot
 * see a missing caller, and neither can a test that mounts the row and reads
 * its text — the row rendered perfectly before. What is pinned is that the
 * control exists, that clicking it reaches the action with the right id, that
 * the count visibly moves, and that a failed write does NOT claim it did.
 *
 * The second half is the database order. `orderTemplates` re-sorts in memory,
 * so the `orderBy` is not about what the tutor sees — it is about `take: 200`,
 * where an unordered query can drop the plans the tutor actually teaches.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { LessonTemplate } from "@/lib/tutor/templates";
import { orderTemplates } from "@/lib/tutor/templates";

/** Link needs no app router here, and a stub keeps the test about the row. */
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/**
 * The actions are mocked, because what is under test is the CALL.
 *
 * The real `noteTemplateUsedAction` is a POST endpoint that resolves a session
 * and increments a row; running it here would test Prisma. The thing that was
 * broken is that nothing invoked it at all, and a spy is the only way to assert
 * that it now is, with the plan's own id.
 */
const actions = vi.hoisted(() => ({
  noteUsed: vi.fn(),
  retireTemplate: vi.fn(),
  saveTemplate: vi.fn(),
  retireResource: vi.fn(),
  saveResource: vi.fn(),
}));

vi.mock("../../_lib/t3-library-actions", () => ({
  noteTemplateUsedAction: actions.noteUsed,
  retireTemplateAction: actions.retireTemplate,
  saveTemplateAction: actions.saveTemplate,
  retireResourceAction: actions.retireResource,
  saveResourceAction: actions.saveResource,
}));

/** The loader half: the session is never read, and the database is a spy. */
const db = vi.hoisted(() => ({
  templateFindMany: vi.fn(),
  resourceFindMany: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn() }));
vi.mock("@/lib/db", () => {
  const prisma = {
    lessonTemplate: { findMany: db.templateFindMany },
    tutorResource: { findMany: db.resourceFindMany },
    resourceLink: { findMany: vi.fn() },
  };
  return { prisma, default: prisma };
});

import { Library } from "../Library";
import { loadLibrary } from "../../_lib/t3-library-data";
import type { TutorScope } from "../../_lib/t3-data";

afterEach(cleanup);

const plan = (over: Partial<LessonTemplate> = {}): LessonTemplate => ({
  id: "plan-1",
  name: "Projectiles intro",
  subject: "Physics",
  topics: "Resolve the components, then two past-paper questions.",
  homework: "Paper 2, questions 4 to 7.",
  notes: "They always drop the sign on the vertical component.",
  durationMinutes: 60,
  usageCount: 0,
  lastUsedAt: null,
  ...over,
});

const teachButton = () => screen.getByRole("button", { name: "Teach from this" });
const pageText = () => document.body.textContent ?? "";

describe("teaching from a plan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.noteUsed.mockResolvedValue({ ok: true, message: "" });
  });

  it("offers the control on the row at all — the missing caller was the whole bug", () => {
    render(<Library templates={[plan()]} grouped={[]} />);
    expect(teachButton()).toBeInTheDocument();
  });

  it("records the use against the plan's own id", async () => {
    render(<Library templates={[plan({ id: "plan-42" })]} grouped={[]} />);
    fireEvent.click(teachButton());

    await waitFor(() => expect(actions.noteUsed).toHaveBeenCalledTimes(1));
    const form = actions.noteUsed.mock.calls[0]?.[0] as FormData;
    // The action takes no tutor id by design — it resolves that from the
    // session — so the id of the plan is the entire payload, and sending the
    // wrong one would silently promote somebody else's row in the picker.
    expect(form.get("id")).toBe("plan-42");
  });

  it("stops saying 'Not taught yet' the moment the write comes back", async () => {
    render(<Library templates={[plan()]} grouped={[]} />);
    expect(pageText()).toContain("Not taught yet");

    fireEvent.click(teachButton());

    // Singular, because one is one: the row says it in words rather than
    // printing a bare 1, which does not tell a tutor whether that is a lot.
    await waitFor(() => expect(pageText()).toContain("Taught 1 time"));
    expect(pageText()).not.toContain("Not taught yet");
  });

  it("counts from the row's real figure, not from zero", async () => {
    render(<Library templates={[plan({ usageCount: 6, lastUsedAt: new Date("2026-11-01") })]} grouped={[]} />);
    fireEvent.click(teachButton());

    await waitFor(() => expect(pageText()).toContain("Taught 7 times"));
  });

  it("does not claim the plan was taught when the write failed", async () => {
    // The honest-degradation rule, in the one place it is cheap to break: the
    // count is bumped in local state so the row is not stale, and a local bump
    // that ignored the result would be the page inventing a fact about the
    // tutor's work. The error is the tutor's, not the console's.
    actions.noteUsed.mockResolvedValue({ ok: false, error: "That plan is not in your library." });
    render(<Library templates={[plan()]} grouped={[]} />);

    fireEvent.click(teachButton());

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("not in your library"));
    expect(pageText()).toContain("Not taught yet");
    expect(pageText()).not.toContain("Taught 1 time");
  });

  it("says so rather than going quiet when the write never arrives", async () => {
    // Not the same as `{ ok: false }`: the action swallows database faults, so
    // a rejection here is the request itself failing. The count did not move,
    // and a row that silently keeps reading "Not taught yet" with no reason
    // given is precisely the complaint this work order came from.
    actions.noteUsed.mockRejectedValue(new Error("offline"));
    render(<Library templates={[plan()]} grouped={[]} />);

    fireEvent.click(teachButton());

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/not counted yet/i));
    expect(pageText()).toContain("Not taught yet");
  });

  it("does not put the Retire button into a pending state", async () => {
    // The two writes on this row are unrelated. Sharing one `useTransition`
    // between them makes the next button read "Retiring…" and go disabled
    // while a counter ticks, which reads as "your plan is being deleted".
    render(<Library templates={[plan()]} grouped={[]} />);
    fireEvent.click(teachButton());

    const retire = screen.getByRole("button", { name: "Retire" });
    expect(retire).toBeEnabled();
    expect(pageText()).not.toContain("Retiring");
    await waitFor(() => expect(actions.noteUsed).toHaveBeenCalled());
  });

  it("counts one lesson once, however many times the block is toggled", async () => {
    render(<Library templates={[plan()]} grouped={[]} />);

    fireEvent.click(teachButton());
    await waitFor(() => expect(actions.noteUsed).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(teachButton());

    // Re-opening is the same lesson. Counting it again would promote whichever
    // plan the tutor fidgeted with to the top of a picker opened mid-lesson.
    await waitFor(() => expect(screen.getByText(/Ready for the lesson note/i)).toBeInTheDocument());
    expect(actions.noteUsed).toHaveBeenCalledTimes(1);
  });
});

describe("the note text it hands over", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actions.noteUsed.mockResolvedValue({ ok: true, message: "" });
  });

  /**
   * Opening also fires the bookkeeping write, so it is awaited here.
   *
   * Not for the assertion's sake — the block is on screen synchronously — but
   * because the write settles into `setCountedHere` after the click, and a
   * state update landing outside `act` is a warning on every test in this
   * block that reads like a bug in the component.
   */
  const open = async (template: LessonTemplate) => {
    render(<Library templates={[template]} grouped={[]} />);
    fireEvent.click(teachButton());
    await waitFor(() => expect(screen.getByText(/Ready for the lesson note/i)).toBeInTheDocument());
    await waitFor(() => expect(actions.noteUsed).toHaveBeenCalled());
  };

  it("NEVER puts the tutor's private notes on the plan into the note text", async () => {
    // This is the one rule `applyTemplate` exists to enforce, and the reason
    // this block goes through it instead of reading the fields directly.
    // `topicsCovered` and `homework` are both read by the parent report, so a
    // leak here puts a tutor's candid "they always drop the sign" in front of
    // the family, for every lesson taught from that plan, silently.
    const secret = "They always drop the sign on the vertical component.";
    await open(plan({ notes: secret }));

    for (const box of screen.getAllByRole("textbox")) {
      expect((box as HTMLTextAreaElement).value).not.toContain(secret);
    }
  });

  it("says out loud that the private notes are being withheld", async () => {
    // A guarantee the tutor cannot see is a guarantee they cannot rely on, and
    // a tutor who does not trust the private box writes nothing in it.
    await open(plan());
    expect(screen.getByText(/never copied into a note or a parent report/i)).toBeInTheDocument();
  });

  it("hands over the two fields the family does see, under the note form's own labels", async () => {
    const template = plan();
    await open(template);

    const covered = screen.getByLabelText(/What the lesson covered/) as HTMLTextAreaElement;
    const homework = screen.getByLabelText(/^Homework/) as HTMLTextAreaElement;
    expect(covered.value).toBe(template.topics);
    expect(homework.value).toBe(template.homework);
    // The labels match NoteDesk's word for word so there is no guessing which
    // box each block is pasted into.
    expect(pageText()).toContain("the family sees this");
  });

  it("offers no empty homework box for a plan that sets none", async () => {
    await open(plan({ homework: null }));

    expect(screen.getByLabelText(/What the lesson covered/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Homework/)).toBeNull();
  });

  it("points at the page where the note is actually written", async () => {
    // The library does not know which class the tutor is writing up, so it
    // hands the text over rather than filling a box. Dropping the tutor on
    // /tutor/notes is the difference between that and a dead end.
    await open(plan());
    expect(screen.getByRole("link", { name: /Open lesson notes/i })).toHaveAttribute("href", "/tutor/notes");
  });

  it("leaves the text selectable, since a browser can refuse the clipboard", async () => {
    // navigator.clipboard is absent over plain http and in older browsers, and
    // jsdom does not implement it either — so a Copy button is never the only
    // way out. Readonly, because this is a view of the plan, not the note.
    await open(plan());
    const covered = screen.getByLabelText(/What the lesson covered/) as HTMLTextAreaElement;

    expect(covered).toHaveAttribute("readonly");
    expect(screen.getAllByRole("button", { name: "Copy" }).length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* The order the 200 plans are chosen in                                      */
/* -------------------------------------------------------------------------- */

const scope: TutorScope = {
  tutorId: "tutor-1",
  userId: "user-1",
  displayName: "A Tutor",
  timezone: "Asia/Kolkata",
  currency: "INR",
  hourlyRate: null,
};

describe("loadLibrary's template order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.templateFindMany.mockResolvedValue([]);
    db.resourceFindMany.mockResolvedValue([]);
  });

  const orderBy = async () => {
    await loadLibrary(scope);
    const args = db.templateFindMany.mock.calls[0]?.[0] as {
      orderBy: Array<Record<string, unknown>>;
      take: number;
    };
    return args;
  };

  it("asks the database for the most recently taught plans first", async () => {
    const args = await orderBy();
    expect(args.orderBy[0]).toEqual({ lastUsedAt: { sort: "desc", nulls: "last" } });
  });

  it("puts never-used plans LAST, which a plain descending sort does not", async () => {
    // Postgres orders nulls FIRST on a DESC sort. `lastUsedAt` is null until a
    // plan is taught from, so `{ lastUsedAt: "desc" }` alone would fill the
    // 200-row slice with the plans the tutor wrote once and never opened —
    // exactly inverting what the order is for. Hence the explicit `nulls`.
    const args = await orderBy();
    expect(args.orderBy[0]).toHaveProperty("lastUsedAt.nulls", "last");
  });

  it("breaks ties the same way orderTemplates does, so the slice and the page agree", async () => {
    const args = await orderBy();
    expect(args.orderBy).toEqual([
      { lastUsedAt: { sort: "desc", nulls: "last" } },
      { usageCount: "desc" },
      { name: "asc" },
    ]);

    // Not a restatement of the line above: it is the same three keys, in the
    // same precedence, that the in-memory comparator uses. If one drifts, the
    // page shows a different "top" than the rows it was handed.
    const ordered = orderTemplates([
      plan({ id: "a", name: "Zeta", usageCount: 2, lastUsedAt: null }),
      plan({ id: "b", name: "Alpha", usageCount: 2, lastUsedAt: null }),
      plan({ id: "c", name: "Taught", usageCount: 1, lastUsedAt: new Date("2026-11-20") }),
    ]);
    expect(ordered.map((row) => row.id)).toEqual(["c", "b", "a"]);
  });

  it("keeps the ceiling, because the order is what makes truncating safe", async () => {
    const args = await orderBy();
    expect(args.take).toBe(200);
  });

  it("still answers with a sentence rather than throwing when the table is absent", async () => {
    // Matched on the Prisma code, never on message text. The library renders
    // `NotMigrated` from this, so an exception here is a 500 on the page.
    db.templateFindMany.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    await expect(loadLibrary(scope)).resolves.toBe("migration-pending");
  });
});
