// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where the admin demo scheduler's Google credentials come from: the hub's
 * `google-calendar` row (credentials and calendar id together), else
 * DCC_GOOGLE_* — never one half from each.
 */

const h = vi.hoisted(() => ({
  storedFields: vi.fn(),
  OAuth2: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("@/lib/integrations/runtime", () => ({ storedFields: h.storedFields }));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: function OAuth2(this: { setCredentials: () => void }, id: string, secret: string) {
        h.OAuth2(id, secret);
        this.setCredentials = () => undefined;
      },
    },
    calendar: () => ({ events: { insert: h.insert, get: vi.fn() } }),
  },
}));

const { createDemoMeeting } = await import("../google-calendar");

const INPUT = { summary: "Demo", description: "", startsAt: new Date("2026-12-10T10:00:00Z"), durationMinutes: 45, attendees: ["a@example.com"] };
const OAUTH = (id: string) => JSON.stringify({ client_id: id, client_secret: "s", refresh_token: "r" });

beforeEach(() => {
  h.storedFields.mockReset().mockResolvedValue(null);
  h.OAuth2.mockReset();
  h.insert.mockReset().mockResolvedValue({ data: { id: "evt-1", hangoutLink: "https://meet.google.com/abc" } });
  vi.stubEnv("DCC_GOOGLE_ENABLED", "true");
  vi.stubEnv("DCC_GOOGLE_CREDENTIALS_JSON", OAUTH("env-client"));
  vi.stubEnv("DCC_GOOGLE_CALENDAR_ID", "env-calendar");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createDemoMeeting credentials", () => {
  it("uses the hub row's client and calendar together", async () => {
    h.storedFields.mockResolvedValue({ credentialsJson: OAUTH("hub-client"), calendarId: "hub-calendar" });

    await expect(createDemoMeeting(INPUT)).resolves.toEqual({ meetLink: "https://meet.google.com/abc", eventId: "evt-1" });

    expect(h.OAuth2).toHaveBeenCalledWith("hub-client", "s");
    expect(h.insert).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "hub-calendar" }));
  });

  it("does not need DCC_GOOGLE_ENABLED when the row is live", async () => {
    vi.stubEnv("DCC_GOOGLE_ENABLED", "");
    h.storedFields.mockResolvedValue({ credentialsJson: OAUTH("hub-client") });

    await createDemoMeeting(INPUT);

    // A row with no calendar id writes to the account's primary calendar, not .env's.
    expect(h.insert).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "primary" }));
  });

  it("falls back to DCC_GOOGLE_* and still honours the .env switch", async () => {
    await createDemoMeeting(INPUT);
    expect(h.OAuth2).toHaveBeenCalledWith("env-client", "s");
    expect(h.insert).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "env-calendar" }));

    vi.stubEnv("DCC_GOOGLE_ENABLED", "false");
    h.insert.mockClear();
    await expect(createDemoMeeting(INPUT)).resolves.toBeNull();
    expect(h.insert).not.toHaveBeenCalled();
  });
});
