// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  awsQuery,
  microUsd,
  parseListObjectsPage,
  parseSesAccount,
  readS3Usage,
  readSesAccount,
  S3_PAGE_CAP,
  sesRegionOf,
  storageCostCents,
} from "../aws";

const KEY = { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" };

function listing(sizes: number[], token: string | null): string {
  return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>b</Name><KeyCount>${sizes.length}</KeyCount><IsTruncated>${token ? "true" : "false"}</IsTruncated>${
    token ? `<NextContinuationToken>${token}</NextContinuationToken>` : ""
  }${sizes.map((size, index) => `<Contents><Key>k${index}</Key><Size>${size}</Size></Contents>`).join("")}</ListBucketResult>`;
}

function stubFetch(...answers: Array<{ status: number; body: string }>) {
  const fetchMock = vi.fn(async () => {
    const answer = answers.shift() ?? { status: 500, body: "" };
    return new Response(answer.body, { status: answer.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("pure helpers", () => {
  it("builds SigV4's canonical query: sorted keys, RFC 3986 escapes", () => {
    expect(awsQuery({ "max-keys": "1000", "list-type": "2", "continuation-token": "a+b/c=(d)*!" })).toBe(
      "continuation-token=a%2Bb%2Fc%3D%28d%29%2A%21&list-type=2&max-keys=1000",
    );
  });

  it("reads the region from an SES SMTP host and nothing else", () => {
    expect(sesRegionOf("email-smtp.ap-south-1.amazonaws.com")).toBe("ap-south-1");
    expect(sesRegionOf(" EMAIL-SMTP.eu-west-2.amazonaws.com ")).toBe("eu-west-2");
    expect(sesRegionOf("smtp.example.com")).toBeNull();
    expect(sesRegionOf(undefined)).toBeNull();
  });

  it("parses GetAccount, and refuses a body without a quota", () => {
    const body = JSON.stringify({
      SendQuota: { Max24HourSend: 50000, MaxSendRate: 14, SentLast24Hours: 1234 },
      ProductionAccessEnabled: true,
      SendingEnabled: true,
      EnforcementStatus: "HEALTHY",
    });
    expect(parseSesAccount(body)).toEqual({
      max24HourSend: 50000,
      maxSendRate: 14,
      sentLast24Hours: 1234,
      productionAccess: true,
      sendingEnabled: true,
      enforcementStatus: "HEALTHY",
    });
    expect(parseSesAccount("{}")).toBeNull();
    expect(parseSesAccount("<html>")).toBeNull();
  });

  it("parses a listing page and unescapes the continuation token", () => {
    expect(parseListObjectsPage(listing([10, 20], "a&amp;b"))).toEqual({ objects: 2, bytes: BigInt(30), nextToken: "a&b" });
    expect(parseListObjectsPage(listing([], null))).toEqual({ objects: 0, bytes: BigInt(0), nextToken: null });
    expect(parseListObjectsPage("<Error><Code>AccessDenied</Code></Error>")).toBeNull();
  });

  it("prices storage in whole cents without a float", () => {
    expect(microUsd("0.025")).toBe(BigInt(25_000));
    expect(microUsd("1")).toBe(BigInt(1_000_000));
    expect(microUsd("2.5e3")).toBeNull();
    const gib = BigInt(1024 ** 3);
    expect(storageCostCents(gib * BigInt(400), BigInt(25_000))).toBe(1000);
    // 2.5 cents rounds half up.
    expect(storageCostCents(gib, BigInt(25_000))).toBe(3);
    expect(storageCostCents(BigInt(0), BigInt(25_000))).toBe(0);
  });
});

describe("readS3Usage", () => {
  it("follows continuation tokens, signing the query it sends", async () => {
    const fetchMock = stubFetch({ status: 200, body: listing([100, 200], "next+1") }, { status: 200, body: listing([300], null) });

    const usage = await readS3Usage(KEY, "ibgram-uploads", "ap-south-1", null);

    expect(usage).toMatchObject({ objects: 3, bytes: 600, capped: false, usdPerGbMonth: "0.025", costCents: 0 });
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://ibgram-uploads.s3.ap-south-1.amazonaws.com/?continuation-token=next%2B1&list-type=2&max-keys=1000");
    expect((init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//);
  });

  it("stops at the page cap and says the counts are a floor", async () => {
    stubFetch(...Array.from({ length: S3_PAGE_CAP + 1 }, () => ({ status: 200, body: listing([1], "more") })));
    const usage = await readS3Usage(KEY, "ibgram-uploads", "us-east-1", null);
    expect(usage).toMatchObject({ objects: S3_PAGE_CAP, capped: true, costCents: null, usdPerGbMonth: null });
  });

  it("names the missing permission on a 403, and refuses a bucket name that is not one", async () => {
    stubFetch({ status: 403, body: "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>" });
    await expect(readS3Usage(KEY, "ibgram-uploads", "ap-south-1", null)).rejects.toThrow(/s3:ListBucket.*AccessDenied: Access Denied/);
    await expect(readS3Usage(KEY, "evil.com/#", "ap-south-1", null)).rejects.toThrow(/not an S3 bucket name/);
  });
});

describe("readSesAccount", () => {
  it("reads the quota, and names ses:GetAccount on a 403", async () => {
    const fetchMock = stubFetch(
      { status: 200, body: JSON.stringify({ SendQuota: { Max24HourSend: -1, MaxSendRate: 1, SentLast24Hours: 0 } }) },
      { status: 403, body: JSON.stringify({ message: "User is not authorized" }) },
    );
    expect(await readSesAccount(KEY, "ap-south-1")).toMatchObject({ max24HourSend: -1, productionAccess: false });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("https://email.ap-south-1.amazonaws.com/v2/email/account");
    await expect(readSesAccount(KEY, "ap-south-1")).rejects.toThrow(/ses:GetAccount.*not authorized/);
  });
});
