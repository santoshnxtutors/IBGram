// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `aiSettings()`: the hub's `llm` row ahead of `.env`, the key and its
 * provider from one place, the model allowed to fall through.
 */

const storedFields = vi.fn();
vi.mock("@/lib/integrations/runtime", () => ({ storedFields }));

const { aiSettings, DEFAULT_MODEL } = await import("./config");

beforeEach(() => {
  storedFields.mockReset().mockResolvedValue(null);
  vi.stubEnv("OPENAI_API_KEY", "sk-env");
  vi.stubEnv("GENAI_PROVIDER", "");
  vi.stubEnv("OPENAI_MODEL", "");
  vi.stubEnv("AI_MODEL", "gpt-env-model");
  vi.stubEnv("OPENAI_MODEL_FAST", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("aiSettings", () => {
  it("is .env, unchanged, before the hub holds a key", async () => {
    await expect(aiSettings()).resolves.toEqual({ provider: "openai", model: "gpt-env-model", key: "sk-env", enabled: true });
    expect(storedFields).toHaveBeenCalledWith("llm", ["apiKey"]);
  });

  it("takes the key, provider and model from the row", async () => {
    storedFields.mockResolvedValue({ apiKey: "sk-hub", provider: "OpenAI", model: "gpt-hub" });
    await expect(aiSettings()).resolves.toEqual({ provider: "openai", model: "gpt-hub", key: "sk-hub", enabled: true });
  });

  it("keeps the .env model when the row names none", async () => {
    storedFields.mockResolvedValue({ apiKey: "sk-hub" });
    await expect(aiSettings()).resolves.toMatchObject({ key: "sk-hub", model: "gpt-env-model" });

    vi.stubEnv("AI_MODEL", "");
    await expect(aiSettings()).resolves.toMatchObject({ model: DEFAULT_MODEL });
  });

  it("is not enabled for a provider this build cannot call, even with a key", async () => {
    // An Anthropic key sent to OpenAI's endpoint is a request that cannot succeed.
    storedFields.mockResolvedValue({ apiKey: "sk-ant-hub", provider: "anthropic" });
    await expect(aiSettings()).resolves.toMatchObject({ provider: "anthropic", enabled: false });
  });

  it("is not enabled with no key anywhere", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    await expect(aiSettings()).resolves.toMatchObject({ key: null, enabled: false });
  });
});
