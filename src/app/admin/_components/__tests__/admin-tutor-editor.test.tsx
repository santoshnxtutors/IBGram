import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminTutorRecord } from "../../_types/admin";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../MediaPicker", () => ({ MediaPicker: () => null }));

import { AdminTutorEditor } from "../AdminForms";
import { suggestPassword } from "../../tutors/_components/TutorEditorPanels";

const tutor = {
  id: "t-1",
  name: "Asha Rao",
  slug: "asha-rao",
  headline: "IB maths",
  bio: "Old bio",
  curriculums: "IB",
  ibProgrammes: [],
  ibSubjects: [],
  igcseSubjects: [],
  subjectLevels: [],
  teachingModes: ["online"],
  primaryCity: "Mumbai",
  availableCities: ["Mumbai", "Gurugram"],
  availableAreas: ["Bandra", "Sector 56"],
  availableSectors: [],
  availableSocieties: [],
  nearbySchools: [],
  travelNotes: "",
  availabilityNotes: "",
  verificationStatus: "pending",
  profileStatus: "active",
  rating: 0,
  reviews: 0,
  hourlyRate: 1500,
  currency: "INR",
  lastUpdated: "2026-11-01",
} satisfies AdminTutorRecord;

/** Any one of these in a PATCH deletes and rebuilds every location row in one city. */
const LOCATION_KEYS = ["primaryCitySlug", "areas", "sectors", "societies", "teachingModes", "travelNotes"];

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ ok: true, slug: "asha-rao", login: { email: "asha@example.com", emailed: true } }), {
        status: 200,
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const field = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`);

async function save(container: HTMLElement) {
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}

describe("editing a tutor", () => {
  it("a save that edits no location field sends none, so it cannot rebuild the tutor's locations", async () => {
    const { container } = render(<AdminTutorEditor tutor={tutor} />);
    fireEvent.change(field(container, "bio")!, { target: { value: "Fixed a typo" } });

    const { body } = await save(container);
    expect(body.bio).toBe("Fixed a typo");
    for (const key of LOCATION_KEYS) expect(body).not.toHaveProperty(key);
  });

  it("editing one location field sends the whole group", async () => {
    const { container } = render(<AdminTutorEditor tutor={tutor} />);
    fireEvent.change(field(container, "areas")!, { target: { value: "Bandra, Juhu" } });

    const { body } = await save(container);
    expect(body).toMatchObject({ primaryCitySlug: "Mumbai", areas: ["Bandra", "Juhu"] });
    for (const key of LOCATION_KEYS) expect(body).toHaveProperty(key);
  });
});

describe("creating a tutor", () => {
  it("asks for a required login last, with no shared default password and no bare rate field", async () => {
    const { container } = render(<AdminTutorEditor />);
    const email = field(container, "loginEmail") as HTMLInputElement;
    const password = field(container, "loginPassword") as HTMLInputElement;

    // The rate is set in the editor, where the four plans are previewed.
    expect(field(container, "hourlyRate")).toBeNull();
    expect(email.required && password.required).toBe(true);
    expect(password.value).toBe("");
    expect(field(container, "travelNotes")!.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Suggest one" }));
    expect(password.value.length).toBeGreaterThanOrEqual(10);

    fireEvent.change(field(container, "displayName")!, { target: { value: "Asha Rao" } });
    fireEvent.change(field(container, "primaryCitySlug")!, { target: { value: "Mumbai" } });
    fireEvent.change(email, { target: { value: "asha@example.com" } });
    const { url, body } = await save(container);

    expect(url).toBe("/admin/api/tutors/");
    expect(body).toMatchObject({ loginEmail: "asha@example.com", loginPassword: password.value });
    // One request: the login is created with the tutor, not by a second, optional call.
    await screen.findAllByText("Saved, and a login was created for asha@example.com.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("suggests a new password on every click", () => {
    expect(suggestPassword()).not.toBe(suggestPassword());
  });
});
