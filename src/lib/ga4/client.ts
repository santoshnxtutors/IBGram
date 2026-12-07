import { GoogleAuthError, clearGoogleTokens, mintGoogleToken } from "@/lib/google/token";
import { loadIntegration } from "@/lib/integrations/store";
import { parseServiceAccount, type ServiceAccount } from "@/lib/gsc/credentials";

/**
 * Google Analytics 4, the Data API, read-only.
 *
 * Phase 9 asks for "GA4 in-panel — sessions, source/medium, landing pages,
 * conversions, correlated with GSC on one screen". This is the wire half.
 *
 * ## Why it mirrors the GSC client rather than sharing more with it
 *
 * The result type is deliberately the same shape as `GscResult`: an `ok`
 * discriminant, a `reason` on failure, a human sentence, and a `fetchedAt`
 * either way. That is not laziness about naming — it is what lets the panel
 * reuse `GscNotice`, `Freshness` and `CapNote` unchanged, so an analytics
 * failure renders exactly like a Search Console failure instead of growing a
 * second vocabulary of error states on the same screen.
 *
 * What is NOT shared is the transport. `searchAnalytics` paginates with
 * `startRow` over a 25,000-row page; `runReport` takes `limit`/`offset` and
 * returns a typed header/row matrix. Forcing one function over both would be
 * a parameter per difference.
 *
 * ## Never throws
 *
 * Same contract as the GSC client, for the same reason: "GA4 is not configured"
 * is a sentence a board renders, not a 500 on an admin page. Every path
 * returns a result object.
 */

export type Ga4FailureReason =
  /** No service account, or no property id. The expected state until it is set up. */
  | "not-configured"
  /** The credential was refused — rotated key, or the account lost property access. */
  | "unauthorised"
  /** Google's own quota. Worth saying plainly; retrying immediately makes it worse. */
  | "rate-limited"
  /** Anything else: network, 5xx, a body that did not parse. */
  | "unavailable";

export type Ga4Failure = {
  ok: false;
  reason: Ga4FailureReason;
  message: string;
  fetchedAt: string;
};

export type Ga4Ok<T> = {
  ok: true;
  data: T;
  fetchedAt: string;
  cached: boolean;
};

export type Ga4Result<T> = Ga4Ok<T> | Ga4Failure;

export function isGa4Failure<T>(result: Ga4Result<T>): result is Ga4Failure {
  return !result.ok;
}

const API = "https://analyticsdata.googleapis.com/v1beta";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";

const REFUSED =
  "Google Analytics refused the service account. Check that it still has Viewer access to the property and that the key has not been rotated.";

/* -------------------------------------------------------------------------- */
/* Credential                                                                 */
/* -------------------------------------------------------------------------- */

export type Ga4Credential = {
  account: ServiceAccount;
  propertyId: string;
  source: "integration" | "env";
};

/**
 * The property id, numeric and bare.
 *
 * Google's own UI shows it as "properties/123456789" in some places and
 * "123456789" in others, and an operator will paste whichever they copied.
 * Both are accepted and normalised, because the alternative is a 404 from the
 * API that says nothing about the prefix.
 */
function normalisePropertyId(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim().replace(/^properties\//, "");
  return trimmed && /^\d+$/.test(trimmed) ? trimmed : null;
}

/**
 * Integration store first, then the environment — the same order as GSC.
 *
 * A credential and its property id must come from the SAME source. Mixing a
 * stored key with an env property id queries a property the service account
 * may not have access to, and Google answers 403, which reads as "the key is
 * wrong" when the key is fine.
 */
export async function loadGa4Credential(): Promise<Ga4Credential | null> {
  try {
    const stored = await loadIntegration("ga4");
    const account = parseServiceAccount(stored?.secrets.serviceAccountJson);
    const propertyId = normalisePropertyId(stored?.config.propertyId);
    if (account && propertyId) return { account, propertyId, source: "integration" };
  } catch {
    // The table may not be migrated, or the database may be unreachable.
    // Either way, fall through — an admin board must still render.
  }

  const account = parseServiceAccount(process.env.GA4_SERVICE_ACCOUNT_JSON);
  const propertyId = normalisePropertyId(process.env.GA4_PROPERTY_ID);
  if (account && propertyId) return { account, propertyId, source: "env" };

  return null;
}

/* -------------------------------------------------------------------------- */
/* Cache                                                                      */
/* -------------------------------------------------------------------------- */

type Entry = { value: unknown; fetchedAt: number };
const cache = new Map<string, Entry>();

/**
 * Thirty minutes.
 *
 * Longer than the GSC client's ten, because GA4 is not what anybody refreshes
 * in a loop: the numbers move continuously and nobody acts on a five-minute
 * delta. The real reason is quota — the Data API bills tokens per property per
 * hour, and a board with six panels on a page an operator reloads while
 * reading would exhaust the hourly allowance by itself.
 */
const DEFAULT_TTL_MS = 30 * 60_000;

export function clearGa4Cache(): void {
  cache.clear();
  clearGoogleTokens();
}

function failureFor(error: unknown): Ga4Failure {
  const fetchedAt = new Date().toISOString();
  if (error instanceof GoogleAuthError) {
    if (error.status === 401 || error.status === 403) {
      return { ok: false, reason: "unauthorised", message: error.message, fetchedAt };
    }
    if (error.status === 429) {
      return {
        ok: false,
        reason: "rate-limited",
        message:
          "Google Analytics is rate-limiting this property. The Data API bills tokens per property per hour; this board will work again shortly.",
        fetchedAt,
      };
    }
    return { ok: false, reason: "unavailable", message: error.message, fetchedAt };
  }
  return {
    ok: false,
    reason: "unavailable",
    message:
      "Google Analytics could not be reached. This is a connectivity or Google-side problem, not a configuration one.",
    fetchedAt,
  };
}

/* -------------------------------------------------------------------------- */
/* runReport                                                                  */
/* -------------------------------------------------------------------------- */

export type Ga4DateRange = { startDate: string; endDate: string };

export type Ga4ReportQuery = {
  dateRanges: Ga4DateRange[];
  dimensions?: string[];
  metrics: string[];
  limit?: number;
  /** `-metricName` for descending, which is what every board here wants. */
  orderByMetric?: string;
};

/** One row, flattened: dimension values in order, then metric values in order. */
export type Ga4Row = {
  dimensions: string[];
  metrics: number[];
};

export type Ga4Report = {
  rows: Ga4Row[];
  /** Google's own count of matching rows, which can exceed `rows.length`. */
  rowCount: number;
  /** The whole-property totals for the metrics asked for, when Google returns them. */
  totals: number[];
  dimensionNames: string[];
  metricNames: string[];
};

type RawValue = { value?: string };
type RawRow = { dimensionValues?: RawValue[]; metricValues?: RawValue[] };
type RawReport = {
  rows?: RawRow[];
  rowCount?: number;
  totals?: RawRow[];
  dimensionHeaders?: Array<{ name?: string }>;
  metricHeaders?: Array<{ name?: string }>;
};

/**
 * A metric value arrives as a string, and `""` is a real answer meaning zero.
 *
 * `Number("")` is 0, which is right, but `Number("abc")` is NaN — and a NaN in
 * a sum turns every downstream total into NaN, which renders as "NaN" on the
 * page rather than as an error anybody would investigate. Clamped here, once.
 */
const metric = (raw: string | undefined): number => {
  const parsed = Number(raw ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

export async function runReport(
  query: Ga4ReportQuery,
  options: { ttlMs?: number } = {},
): Promise<Ga4Result<Ga4Report>> {
  const credential = await loadGa4Credential();
  if (!credential) {
    return {
      ok: false,
      reason: "not-configured",
      message:
        "Google Analytics is not connected yet. Add the GA4 service-account JSON and the numeric property id in Integrations, then this board fills in on its own.",
      fetchedAt: new Date().toISOString(),
    };
  }

  const key = `ga4:${credential.propertyId}:${JSON.stringify(query)}`;
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < ttl) {
    return {
      ok: true,
      data: hit.value as Ga4Report,
      fetchedAt: new Date(hit.fetchedAt).toISOString(),
      cached: true,
    };
  }

  try {
    const token = await mintGoogleToken(credential.account, SCOPE, REFUSED);
    const response = await fetch(`${API}/properties/${credential.propertyId}:runReport`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        dateRanges: query.dateRanges,
        dimensions: (query.dimensions ?? []).map((name) => ({ name })),
        metrics: query.metrics.map((name) => ({ name })),
        limit: query.limit ?? 100,
        ...(query.orderByMetric
          ? {
              orderBys: [
                {
                  metric: { metricName: query.orderByMetric.replace(/^-/, "") },
                  desc: query.orderByMetric.startsWith("-"),
                },
              ],
            }
          : {}),
      }),
      cache: "no-store",
    });

    if (!response.ok) {
      // The body carries Google's own sentence, which is more specific than
      // anything inferable from the status — "property does not exist" and
      // "caller lacks permission" are both 403 and need different fixes.
      const detail = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      throw new GoogleAuthError(
        response.status,
        detail?.error?.message?.trim() || `Google Analytics answered ${response.status}.`,
      );
    }

    const body = (await response.json()) as RawReport;
    const report: Ga4Report = {
      rows: (body.rows ?? []).map((row) => ({
        dimensions: (row.dimensionValues ?? []).map((value) => value.value ?? ""),
        metrics: (row.metricValues ?? []).map((value) => metric(value.value)),
      })),
      // `rowCount` absent means "as many rows as came back", not zero. Reading
      // it as zero would make every board report "no data" over a full table.
      rowCount: Number(body.rowCount ?? (body.rows ?? []).length) || (body.rows ?? []).length,
      totals: (body.totals?.[0]?.metricValues ?? []).map((value) => metric(value.value)),
      dimensionNames: (body.dimensionHeaders ?? []).map((header) => header.name ?? ""),
      metricNames: (body.metricHeaders ?? []).map((header) => header.name ?? ""),
    };

    const fetchedAt = Date.now();
    cache.set(key, { value: report, fetchedAt });
    return { ok: true, data: report, fetchedAt: new Date(fetchedAt).toISOString(), cached: false };
  } catch (error) {
    // A token minted before a rotation fails once and then keeps failing.
    if (error instanceof GoogleAuthError && (error.status === 401 || error.status === 403)) {
      clearGoogleTokens();
    }
    return failureFor(error);
  }
}
