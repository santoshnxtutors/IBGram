// @vitest-environment node
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptSecrets } from "../../../../src/lib/integrations/crypto";

/** The booking flow's calendar reads the integrations hub's row before .env. */

const h = vi.hoisted(() => ({ findUnique: vi.fn(), remove: vi.fn(), setCredentials: vi.fn() }));

vi.mock("../prisma", () => ({ prisma: { integration: { findUnique: h.findUnique } } }));
vi.mock("../../config/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../config/env", () => ({
  getEnv: () => ({
    DCC_GOOGLE_ENABLED: true,
    DCC_GOOGLE_CREDENTIALS_JSON: JSON.stringify({ client_id: "env", client_secret: "s", refresh_token: "env-token" }),
    DCC_GOOGLE_CALENDAR_ID: "env-calendar",
  }),
}));
vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials = h.setCredentials; } },
    calendar: () => ({ events: { delete: h.remove } }),
  },
}));

const { cancelDemoMeeting } = await import("../google-calendar");

const KEY = randomBytes(32);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", KEY.toString("hex"));
});
afterEach(() => vi.unstubAllEnvs());

describe("backend calendar credentials", () => {
  it("uses the hub's row when it is on, and .env when it is off", async () => {
    const credentialsJson = JSON.stringify({ client_id: "hub", client_secret: "s", refresh_token: "hub-token" });
    const row = { status: "live", config: { calendarId: "hub-calendar" }, secretsEncrypted: encryptSecrets({ credentialsJson }, KEY) };

    h.findUnique.mockResolvedValue(row);
    await cancelDemoMeeting("evt-1");
    expect(h.setCredentials).toHaveBeenLastCalledWith({ refresh_token: "hub-token" });
    expect(h.remove).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: "hub-calendar" }));

    h.findUnique.mockResolvedValue({ ...row, status: "disabled" });
    await cancelDemoMeeting("evt-2");
    expect(h.setCredentials).toHaveBeenLastCalledWith({ refresh_token: "env-token" });
    expect(h.remove).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: "env-calendar" }));
  });
});
