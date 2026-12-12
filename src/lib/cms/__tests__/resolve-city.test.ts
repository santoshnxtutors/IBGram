import { describe, expect, it, vi } from "vitest";

import { resolveCityForTutor } from "../resolve-city";

/** A City table with nothing in it, recording what gets created. */
function emptyTables() {
  return {
    city: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: { name: string; slug: string } }) => ({ id: "c-new", name: data.name, slug: data.slug })),
    },
    country: { findFirst: vi.fn(async () => ({ id: "in" })), create: vi.fn() },
    state: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({ id: "st-other" })) },
  };
}

describe("resolveCityForTutor", () => {
  it("creates a city nobody seeded instead of refusing the tutor", async () => {
    const tx = emptyTables();
    const city = await resolveCityForTutor(tx as never, "  panipat ");

    expect(city).toEqual({ id: "c-new", name: "Panipat", slug: "panipat" });
    expect(tx.state.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: "Other" }) }));
  });

  it("gives a known Gulf city its own country and timezone", async () => {
    const tx = emptyTables();
    await resolveCityForTutor(tx as never, "Riyadh");

    expect(tx.city.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ name: "Riyadh", timezone: "Asia/Riyadh" }) }),
    );
  });

  it("still refuses input with no letters or digits", async () => {
    expect(await resolveCityForTutor(emptyTables() as never, "!!!")).toBeNull();
  });
});
