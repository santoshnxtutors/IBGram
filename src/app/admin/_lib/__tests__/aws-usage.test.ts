import { beforeEach, describe, expect, it, vi } from "vitest";

const loadIntegration = vi.hoisted(() => vi.fn());
const readSesAccount = vi.hoisted(() => vi.fn());
const readS3Usage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("@/lib/integrations/store", () => ({ loadIntegration }));
vi.mock("@/lib/platform/aws", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/aws")>()),
  readSesAccount,
  readS3Usage,
}));

import { loadAwsUsage, NO_AWS_KEY } from "../platform-admin";

const S3_ROW = {
  config: { bucket: "ibgram-uploads", region: "ap-south-1" },
  secrets: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" },
};

beforeEach(() => {
  vi.clearAllMocks();
  loadIntegration.mockImplementation(async (key: string) =>
    key === "s3" ? S3_ROW : { config: { host: "email-smtp.eu-west-1.amazonaws.com" }, secrets: {} },
  );
});

describe("loadAwsUsage", () => {
  it("says what to store when there is no key, and calls AWS for nothing", async () => {
    loadIntegration.mockResolvedValue(null);
    expect(await loadAwsUsage()).toEqual({ ok: false, reason: NO_AWS_KEY });
    expect(readSesAccount).not.toHaveBeenCalled();
    expect(readS3Usage).not.toHaveBeenCalled();
  });

  it("asks SES in the SMTP host's region, and keeps one half when the other fails", async () => {
    readSesAccount.mockRejectedValue(new Error("AWS refused (HTTP 403): the stored key needs ses:GetAccount"));
    readS3Usage.mockResolvedValue({ bucket: "ibgram-uploads", objects: 3 });

    const result = await loadAwsUsage();

    expect(readSesAccount).toHaveBeenCalledWith({ accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" }, "eu-west-1");
    expect(result).toEqual({
      ok: true,
      aws: {
        ses: null,
        sesRegion: "eu-west-1",
        sesProblem: expect.stringContaining("ses:GetAccount"),
        s3: { bucket: "ibgram-uploads", objects: 3 },
        s3Problem: null,
      },
    });
  });

  it("degrades with a sentence when the integrations table cannot be read", async () => {
    loadIntegration.mockRejectedValue(Object.assign(new Error("Can't reach database server"), { code: "P1001" }));
    const result = await loadAwsUsage();
    expect(result.ok).toBe(false);
  });
});
