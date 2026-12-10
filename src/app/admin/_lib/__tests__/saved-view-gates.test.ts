import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Every saved-view action used to need only a signed-in staff account, so a
 * person who could not open /admin/payments could still save, share and keep a
 * view over it. Now each action checks the surface's own capability, sharing
 * needs whoever runs that desk (or people.edit), and making a view private
 * again is always allowed.
 */

const h = vi.hoisted(() => {
  class SavedViewError extends Error {}
  return {
    SavedViewError,
    ctx: { staffId: "s1", capabilities: new Set<string>() } as { staffId: string; capabilities: Set<string> } | null,
    views: new Map<string, { id: string; surface: string }>(),
    createView: vi.fn(async (input: { surface: string }) => ({ id: "new", surface: input.surface })),
    updateView: vi.fn(async (input: { id: string }) => ({ id: input.id })),
    setShared: vi.fn(async (input: { id: string }) => ({ id: input.id })),
    deleteView: vi.fn(async () => undefined),
    reorderViews: vi.fn(async ({ ids }: { ids: readonly string[] }) => ids.length),
  };
});

vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  getStaffContext: vi.fn(async () => h.ctx),
}));
vi.mock("../audit", () => ({ AuditRequiredError: class extends Error {} }));
vi.mock("../saved-views", () => ({
  SavedViewError: h.SavedViewError,
  createView: h.createView,
  updateView: h.updateView,
  setShared: h.setShared,
  deleteView: h.deleteView,
  reorderViews: h.reorderViews,
  setPinned: vi.fn(),
  duplicateView: vi.fn(),
  getView: vi.fn(async (id: string) => h.views.get(id) ?? null),
}));

const { deleteViewAction, reorderViewsAction, saveViewAction, setViewSharedAction, updateViewAction } = await import(
  "../saved-view-actions"
);

const NOT_HERE = "That is not a table a view can be saved against.";

function holds(...capabilities: string[]) {
  h.ctx = { staffId: "s1", capabilities: new Set(capabilities) };
}

beforeEach(() => {
  vi.clearAllMocks();
  holds();
  h.views = new Map([
    ["v-leads", { id: "v-leads", surface: "leads" }],
    ["v-pay", { id: "v-pay", surface: "payments" }],
  ]);
});

describe("saving a view", () => {
  it("is refused on a surface the person cannot open, in the words for one that does not exist", async () => {
    holds("leads.view");
    const result = await saveViewAction({ surface: "payments", surfacePath: "/admin/payments", name: "Failed" });
    expect(result).toEqual({ ok: false, error: NOT_HERE });
    expect(h.createView).not.toHaveBeenCalled();
  });

  it("works on a surface they can open", async () => {
    holds("leads.view");
    expect(await saveViewAction({ surface: "leads", surfacePath: "/admin/leads", name: "Mine" })).toMatchObject({ ok: true });
  });

  it("refuses a surface that is not a table at all, and anyone signed out", async () => {
    holds("leads.view");
    expect(await saveViewAction({ surface: "__proto__", surfacePath: "/admin", name: "x" })).toEqual({ ok: false, error: NOT_HERE });
    h.ctx = null;
    expect(await saveViewAction({ surface: "leads", surfacePath: "/admin/leads", name: "x" })).toMatchObject({ ok: false });
    expect(h.createView).not.toHaveBeenCalled();
  });
});

describe("sharing a view with the team", () => {
  it("needs the desk's manage capability or people.edit, not just view access", async () => {
    holds("leads.view");
    const shared = { surface: "leads", surfacePath: "/admin/leads", name: "Team", shared: true };
    expect(await saveViewAction(shared)).toEqual({ ok: false, error: expect.stringContaining("Sharing a view") });
    expect(await setViewSharedAction({ id: "v-leads", shared: true, surfacePath: "/admin/leads" })).toMatchObject({
      ok: false,
    });
    expect(h.createView).not.toHaveBeenCalled();
    expect(h.setShared).not.toHaveBeenCalled();

    holds("leads.view", "leads.manage");
    expect(await saveViewAction(shared)).toMatchObject({ ok: true });
    holds("leads.view", "people.edit");
    expect(await setViewSharedAction({ id: "v-leads", shared: true, surfacePath: "/admin/leads" })).toMatchObject({
      ok: true,
    });
  });

  it("can always be undone: making a view private needs nothing extra", async () => {
    holds("leads.view");
    expect(await setViewSharedAction({ id: "v-leads", shared: false, surfacePath: "/admin/leads" })).toMatchObject({
      ok: true,
    });
  });
});

describe("views on a surface the person has lost", () => {
  it("can no longer be edited or deleted", async () => {
    holds("leads.view");
    expect(await updateViewAction({ id: "v-pay", surfacePath: "/admin/payments", name: "x" })).toEqual({
      ok: false,
      error: NOT_HERE,
    });
    expect(await deleteViewAction({ id: "v-pay", reason: "tidying up old views", surfacePath: "/admin/payments" })).toEqual({
      ok: false,
      error: NOT_HERE,
    });
    expect(h.updateView).not.toHaveBeenCalled();
    expect(h.deleteView).not.toHaveBeenCalled();
  });

  it("stop a reorder that includes them; a view deleted meanwhile is skipped", async () => {
    holds("leads.view");
    expect(await reorderViewsAction({ ids: ["v-leads", "v-pay"], surfacePath: "/admin/leads" })).toMatchObject({ ok: false });
    expect(h.reorderViews).not.toHaveBeenCalled();

    expect(await reorderViewsAction({ ids: ["v-leads", "gone"], surfacePath: "/admin/leads" })).toMatchObject({ ok: true });
    expect(h.reorderViews).toHaveBeenCalledWith({ ids: ["v-leads", "gone"] });
  });
});
