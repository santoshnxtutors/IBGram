import Link from "next/link";

import { prisma } from "@/lib/db";
import { buildResponseBands, formatShare } from "@/lib/leads/response-bands";

import { getStaffContext, isMissingTableError } from "../_lib/access";
import { scopeWhere, withScope } from "../_lib/scope";

/**
 * Response-time bands on the home page.
 *
 * The spec puts these here and not only on the demand desk, for a reason worth
 * stating: a breach that lives on the desk is seen by whoever is already
 * working the desk. The people who could *staff against it* — a lead deciding
 * where to move somebody this morning — open the dashboard.
 *
 * A self-contained server component with its own queries, deliberately: the
 * dashboard's analytics loader is shared, already heavy, and the Phase 4
 * tables may not exist on every environment. Failing here must leave the rest
 * of the home page intact.
 */

export async function ResponseBands({ now = new Date() }: { now?: Date } = {}) {
  // `leads.view`, matching the pages these bands link into. Without it the
  // links would 404 and the figures would be a tease.
  const viewer = await getStaffContext();
  if (!viewer?.capabilities.has("leads.view")) return null;
  // The viewer's territory and reach, as on the desk the bands link into: an
  // "own" executive's bands are their own leads, not the floor's.
  const scope = scopeWhere(viewer, "demand");

  let bands;
  try {
    const open = { closedAt: null } as const;
    const [onTime, late, waiting, breached, unclocked] = await Promise.all([
      /**
       * Answered and never stamped as breached.
       *
       * Prisma cannot compare two columns in a plain filter, so "answered
       * before the deadline" is read off the breach STAMP rather than by
       * comparing `firstResponseAt` to `slaDueAt`. That makes this figure
       * depend on the sweep having run: with the scheduler switched off,
       * nothing is ever stamped and everything answered reads as on time.
       *
       * Chosen anyway, because the alternative is a raw SQL comparison that
       * would disagree with the demand desk — which reads the same stamp. One
       * definition of "late", enforced in one place, is worth more here than a
       * second one that is independently correct.
       */
      prisma.lead.count({
        where: withScope({ firstResponseAt: { not: null }, slaBreachedAt: null, slaDueAt: { not: null } }, scope),
      }),
      // Answered, but the breach sweep had already stamped it.
      prisma.lead.count({ where: withScope({ firstResponseAt: { not: null }, slaBreachedAt: { not: null } }, scope) }),
      prisma.lead.count({
        where: withScope(
          { ...open, firstResponseAt: null, slaBreachedAt: null, slaDueAt: { not: null, gt: now } },
          scope,
        ),
      }),
      prisma.lead.count({ where: withScope({ ...open, firstResponseAt: null, slaBreachedAt: { not: null } }, scope) }),
      prisma.lead.count({ where: withScope({ ...open, slaDueAt: null }, scope) }),
    ]);

    bands = buildResponseBands({ onTime, late, waiting, breached, unclocked });
  } catch (error) {
    // The Phase 4 migration has not run everywhere. One absent section must
    // not take the home page down with it.
    if (!isMissingTableError(error)) {
      console.error("[dashboard] response bands failed:", error);
    }
    return null;
  }

  if (bands.measured === 0 && bands.bands.every((band) => band.count === 0)) return null;

  return (
    <section
      aria-labelledby="response-bands"
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "14px 16px",
        marginBottom: "24px",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "10px" }}>
        <h2 id="response-bands" className="ac-section" style={{ margin: 0 }}>
          How fast demand is answered
        </h2>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {bands.onTimeRate === null
            ? "Nothing answered yet"
            : `${formatShare(bands.onTimeRate)} of answered enquiries made their SLA`}
        </span>
        {bands.needsAttention && (
          <span style={{ fontSize: "var(--ac-text-xs)", fontWeight: 700, color: "var(--ac-danger)" }}>
            Needs attention
          </span>
        )}
      </div>

      <div
        style={{
          marginTop: "10px",
          display: "grid",
          gap: "1px",
          background: "var(--ac-line)",
          borderRadius: "var(--ac-radius-sm)",
          overflow: "hidden",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
        }}
      >
        {bands.bands.map((band) => (
          <Link
            key={band.key}
            href={band.href}
            style={{ background: "var(--ac-surface)", padding: "10px 12px", textDecoration: "none" }}
          >
            <p className="ac-section truncate" style={{ margin: 0 }}>
              {band.label}
            </p>
            <p
              className="ac-num"
              style={{
                margin: "2px 0 0",
                fontSize: "var(--ac-text-metric)",
                fontWeight: 600,
                lineHeight: 1.1,
                color:
                  band.tone === "danger"
                    ? "var(--ac-danger)"
                    : band.tone === "warn"
                      ? "var(--ac-warn)"
                      : band.tone === "ok"
                        ? "var(--ac-ok)"
                        : "var(--ac-ink)",
              }}
            >
              {band.count}
            </p>
            <p style={{ margin: 0, fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {formatShare(band.share)}
            </p>
          </Link>
        ))}
      </div>
    </section>
  );
}
