import "server-only";

import { sigV4Headers } from "@/lib/integrations/probe";

/**
 * Live AWS usage without an AWS SDK: SES's own send quota (SES v2 GetAccount)
 * and one bucket's object count, size and storage cost (S3 ListObjectsV2),
 * signed with the integrations hub's SigV4 signer.
 *
 * Read-only and bounded: every call has a timeout, the listing stops at
 * `S3_PAGE_CAP` pages or `S3_BUDGET_MS` and then says "at least". The IAM key
 * needs ses:GetAccount and s3:ListBucket, nothing else.
 */

export const AWS_TIMEOUT_MS = 4000;
/** ListObjectsV2 returns up to 1,000 keys a page. */
export const S3_PAGE_CAP = 5;
/** The listing shares the platform page's render; it stops here and says so. */
export const S3_BUDGET_MS = 5000;
/** A page of 1,000 keys is ~300 KB of XML. Anything far past that is not a listing. */
const MAX_BODY_CHARS = 2_000_000;

/** S3 Standard list price for the first 50 TB in ap-south-1. Other regions need PLATFORM_S3_USD_PER_GB_MONTH. */
export const AP_SOUTH_1_STANDARD_USD_PER_GB_MONTH = "0.025";

export type AwsKey = { accessKeyId: string; secretAccessKey: string };

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** SigV4's query encoding: keys sorted, RFC 3986, so `!'()*` are escaped too. */
export function awsQuery(params: Record<string, string>): string {
  const encode = (value: string) =>
    encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return Object.keys(params)
    .sort()
    .map((key) => `${encode(key)}=${encode(params[key]!)}`)
    .join("&");
}

/** The region in an SES SMTP host such as email-smtp.ap-south-1.amazonaws.com. */
export function sesRegionOf(host: string | null | undefined): string | null {
  const region = host
    ?.trim()
    .toLowerCase()
    .match(/^email-smtp(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com$/)?.[1];
  return region && REGION.test(region) ? region : null;
}

/** AWS's own words from an error body: XML (S3) or JSON (SES), capped. */
export function awsErrorText(body: string): string {
  const xml = body.match(/<Code>([^<]*)<\/Code>[\s\S]*?<Message>([^<]*)<\/Message>/);
  if (xml) return `${xml[1]}: ${xml[2]}`.slice(0, 200);
  try {
    const json = JSON.parse(body) as { message?: unknown; Message?: unknown };
    const message = json.message ?? json.Message;
    return typeof message === "string" ? message.slice(0, 200) : "";
  } catch {
    return "";
  }
}

export type SesAccount = {
  /** -1 means SES set no daily ceiling. */
  max24HourSend: number;
  maxSendRate: number;
  sentLast24Hours: number;
  /** false: still in the sandbox, verified recipients only. */
  productionAccess: boolean;
  sendingEnabled: boolean;
  enforcementStatus: string | null;
};

export function parseSesAccount(body: string): SesAccount | null {
  let data: {
    SendQuota?: { Max24HourSend?: unknown; MaxSendRate?: unknown; SentLast24Hours?: unknown };
    ProductionAccessEnabled?: unknown;
    SendingEnabled?: unknown;
    EnforcementStatus?: unknown;
  };
  try {
    data = JSON.parse(body) as typeof data;
  } catch {
    return null;
  }
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const max = number(data.SendQuota?.Max24HourSend);
  const rate = number(data.SendQuota?.MaxSendRate);
  const sent = number(data.SendQuota?.SentLast24Hours);
  if (max === null || rate === null || sent === null) return null;
  return {
    max24HourSend: max,
    maxSendRate: rate,
    sentLast24Hours: sent,
    productionAccess: data.ProductionAccessEnabled === true,
    sendingEnabled: data.SendingEnabled !== false,
    enforcementStatus: typeof data.EnforcementStatus === "string" ? data.EnforcementStatus : null,
  };
}

export type S3Page = { objects: number; bytes: bigint; nextToken: string | null };

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** One ListObjectsV2 page. `<Size>` only appears inside `<Contents>`, one per object. */
export function parseListObjectsPage(xml: string): S3Page | null {
  if (!xml.includes("<ListBucketResult")) return null;
  let bytes = BigInt(0);
  for (const match of xml.matchAll(/<Size>(\d+)<\/Size>/g)) bytes += BigInt(match[1]!);
  const token = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1];
  return {
    objects: xml.match(/<Contents>/g)?.length ?? 0,
    bytes,
    nextToken:
      xml.includes("<IsTruncated>true</IsTruncated>") && token
        ? token.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name]!)
        : null,
  };
}

/** "0.025" as micro-dollars, without a float. null when it is not a plain decimal. */
export function microUsd(value: string): bigint | null {
  const match = value.trim().match(/^(\d{1,6})(?:\.(\d{1,6}))?$/);
  if (!match) return null;
  return BigInt(match[1]!) * BigInt(1_000_000) + BigInt((match[2] ?? "").padEnd(6, "0"));
}

// BigInt() calls, not literals: the build targets ES2017.
const GIB = BigInt(1024 ** 3);

/** Storage cost a month in US cents, rounded half up. AWS bills S3 per GiB-month. */
export function storageCostCents(bytes: bigint, microUsdPerGbMonth: bigint): number {
  const microPerCentGib = GIB * BigInt(10_000);
  return Number((bytes * microUsdPerGbMonth + microPerCentGib / BigInt(2)) / microPerCentGib);
}

async function signedGet(input: {
  host: string;
  path: string;
  query: string;
  region: string;
  service: string;
  key: AwsKey;
}): Promise<{ status: number; body: string }> {
  try {
    const response = await fetch(`https://${input.host}${input.path}${input.query ? `?${input.query}` : ""}`, {
      headers: sigV4Headers({
        method: "GET",
        host: input.host,
        path: input.path,
        query: input.query,
        region: input.region,
        service: input.service,
        accessKeyId: input.key.accessKeyId,
        secretAccessKey: input.key.secretAccessKey,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(AWS_TIMEOUT_MS),
    });
    const body = (await response.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`${input.host} did not answer within ${AWS_TIMEOUT_MS / 1000} seconds.`);
    }
    throw new Error(`${input.host} could not be reached: ${error instanceof Error ? error.message : String(error)}.`);
  }
}

export async function readSesAccount(key: AwsKey, region: string): Promise<SesAccount> {
  if (!REGION.test(region)) throw new Error(`"${region}" is not an AWS region.`);
  const { status, body } = await signedGet({
    host: `email.${region}.amazonaws.com`,
    path: "/v2/email/account",
    query: "",
    region,
    service: "ses",
    key,
  });
  if (status === 200) {
    const account = parseSesAccount(body);
    if (account) return account;
    throw new Error("SES answered, but not with the account's send quota.");
  }
  if (status === 403) {
    throw new Error(`AWS refused (HTTP 403): the stored key needs ses:GetAccount in ${region}. ${awsErrorText(body)}`.trim());
  }
  throw new Error(`SES answered HTTP ${status}. ${awsErrorText(body)}`.trim());
}

export type S3Usage = {
  bucket: string;
  region: string;
  objects: number;
  bytes: number;
  /** The listing stopped at its page cap or time budget: the counts are a floor. */
  capped: boolean;
  /** Storage only, a month, in US cents. null when no price is known for the region. */
  costCents: number | null;
  usdPerGbMonth: string | null;
};

export async function readS3Usage(
  key: AwsKey,
  bucket: string,
  region: string,
  priceOverride: string | null | undefined,
): Promise<S3Usage> {
  if (!BUCKET.test(bucket)) throw new Error(`"${bucket}" is not an S3 bucket name.`);
  if (!REGION.test(region)) throw new Error(`"${region}" is not an AWS region.`);

  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const deadline = Date.now() + S3_BUDGET_MS;
  let objects = 0;
  let bytes = BigInt(0);
  let token: string | null = null;

  for (let page = 0; page < S3_PAGE_CAP && (page === 0 || Date.now() < deadline); page += 1) {
    const params: Record<string, string> = { "list-type": "2", "max-keys": "1000" };
    if (token) params["continuation-token"] = token;
    const { status, body } = await signedGet({ host, path: "/", query: awsQuery(params), region, service: "s3", key });
    if (status === 403) {
      throw new Error(`AWS refused (HTTP 403): the stored key needs s3:ListBucket on ${bucket}. ${awsErrorText(body)}`.trim());
    }
    if (status !== 200) throw new Error(`S3 answered HTTP ${status}. ${awsErrorText(body)}`.trim());
    const parsed = parseListObjectsPage(body);
    if (!parsed) throw new Error("S3 answered, but not with a bucket listing.");
    objects += parsed.objects;
    bytes += parsed.bytes;
    token = parsed.nextToken;
    if (!token) break;
  }

  const override = priceOverride?.trim() || null;
  const price = override ?? (region === "ap-south-1" ? AP_SOUTH_1_STANDARD_USD_PER_GB_MONTH : null);
  const micro = price === null ? null : microUsd(price);
  return {
    bucket,
    region,
    objects,
    bytes: Number(bytes),
    capped: token !== null,
    costCents: micro === null ? null : storageCostCents(bytes, micro),
    usdPerGbMonth: micro === null ? null : price,
  };
}
