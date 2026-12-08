import "server-only";

import { emitEvent } from "@/lib/automation/emit";
import { prisma } from "@/lib/db";
import { activeBusinessHours } from "@/lib/settings/store";

import { pickOwner, type RoutingCandidate, type RoutingRuleInput, type RoutingStrategy } from "./routing";
import { dueAt, type SlaPolicyInput } from "./sla";

/**
 * Turning an intake row into owned work.
 *
 * This is the only place a `Lead` is created. It is deliberately defensive in
 * one direction: the public site has ALREADY accepted the enquiry by the time
 * this runs, so nothing here may throw back into the submit handler. A lead
 * that exists unowned is a visible problem somebody can fix; a 500 on the
 * contact form is a customer who thinks we are broken and a lead that never
 * existed at all.
 *
 * The decision itself lives in `./routing`, which is pure. This module only
 * gathers the inputs, writes the result, and records why.
 */

export type IngestInput = {
  /** "ContactLead" | "DemoRequest" | "Tutor" | "JobApplication" */
  sourceType: string;
  sourceId: string;
  /** The page, campaign or form it arrived through. */
  source?: string | null;
  subject?: string | null;
  curriculum?: string | null;
  city?: string | null;
  language?: string | null;
  value?: number | null;
  currency?: string;
  /** Injectable so the whole path is testable against a fixed clock. */
  now?: Date;
  /** The automation run whose webhook caused this enquiry, for the hop guard. */
  parentRunId?: string | null;
};

export type IngestResult = {
  leadId: string | null;
  ownerId: string | null;
  ruleId: string | null;
  slaDueAt: Date | null;
  reason: string;
  /** False when the lead already existed; nothing was re-routed. */
  created: boolean;
};

const SURFACE = "leads";

/** The staff who could conceivably take a lead, with what routing needs. */
async function loadCandidates(): Promise<RoutingCandidate[]> {
  const rows = await prisma.staffMember.findMany({
    // Narrowed here as well as in `isAvailable`: there is no reason to pull
    // offboarded staff across the wire every time a form is submitted.
    where: { status: "active" },
    select: {
      id: true,
      status: true,
      onDutyUntil: true,
      queuePaused: true,
      skills: true,
      memberships: { select: { teamId: true } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    onDutyUntil: row.onDutyUntil,
    queuePaused: row.queuePaused,
    skills: row.skills,
    teamIds: row.memberships.map((m) => m.teamId),
  }));
}

/** Open leads per owner, for least-loaded. */
async function loadOpenCounts(): Promise<Record<string, number>> {
  const grouped = await prisma.lead.groupBy({
    by: ["ownerId"],
    where: { closedAt: null, ownerId: { not: null } },
    _count: { _all: true },
  });
  const out: Record<string, number> = Object.create(null);
  for (const row of grouped) {
    if (row.ownerId) out[row.ownerId] = row._count._all;
  }
  return out;
}

/**
 * Who each rule assigned to last.
 *
 * One query over the newest routed leads rather than one per rule: the cursor
 * only needs the most recent owner per rule, and a per-rule query would make
 * ingestion cost scale with the number of rules.
 */
async function loadRoundRobinCursors(): Promise<Record<string, string>> {
  const recent = await prisma.lead.findMany({
    where: { routedByRuleId: { not: null }, ownerId: { not: null } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { routedByRuleId: true, ownerId: true },
  });

  const out: Record<string, string> = Object.create(null);
  for (const row of recent) {
    // Newest first, so the first sighting of a rule is its cursor.
    if (row.routedByRuleId && row.ownerId && !(row.routedByRuleId in out)) {
      out[row.routedByRuleId] = row.ownerId;
    }
  }
  return out;
}

/**
 * Route and clock one intake row.
 *
 * Idempotent on `(sourceType, sourceId)`: a retried webhook or a double-submit
 * finds the existing lead and returns it untouched rather than re-routing,
 * which would hand the same enquiry to a second owner.
 */
export async function ingestLead(input: IngestInput): Promise<IngestResult> {
  const now = input.now ?? new Date();

  try {
    const existing = await prisma.lead.findUnique({
      where: { sourceType_sourceId: { sourceType: input.sourceType, sourceId: input.sourceId } },
      select: { id: true, ownerId: true, routedByRuleId: true, slaDueAt: true },
    });
    if (existing) {
      return {
        leadId: existing.id,
        ownerId: existing.ownerId,
        ruleId: existing.routedByRuleId,
        slaDueAt: existing.slaDueAt,
        reason: "already ingested",
        created: false,
      };
    }

    const [ruleRows, candidates, load, lastAssigned, policyRow] = await Promise.all([
      prisma.routingRule.findMany({
        where: { surface: SURFACE, enabled: true },
        orderBy: [{ priority: "asc" }, { id: "asc" }],
      }),
      loadCandidates(),
      loadOpenCounts(),
      loadRoundRobinCursors(),
      prisma.slaPolicy.findFirst({ where: { surface: SURFACE, stage: "new", enabled: true } }),
    ]);

    const rules: RoutingRuleInput[] = ruleRows.map((row) => ({
      id: row.id,
      name: row.name,
      priority: row.priority,
      enabled: row.enabled,
      // `match` is Json, so it arrives as unknown. Narrowed rather than cast:
      // a malformed rule should behave as a catch-all, not crash ingestion.
      match: row.match && typeof row.match === "object" && !Array.isArray(row.match)
        ? (row.match as Record<string, never>)
        : {},
      strategy: row.strategy as RoutingStrategy,
      targetTeamId: row.targetTeamId,
      targetStaffId: row.targetStaffId,
    }));

    const decision = pickOwner({
      rules,
      candidates,
      lead: {
        subject: input.subject,
        curriculum: input.curriculum,
        city: input.city,
        language: input.language,
        value: input.value,
      },
      load,
      lastAssigned,
      now,
    });

    const policy: SlaPolicyInput | null = policyRow
      ? {
          id: policyRow.id,
          stage: policyRow.stage,
          minutes: policyRow.minutes,
          businessHoursOnly: policyRow.businessHoursOnly,
          escalateToId: policyRow.escalateToId,
          enabled: policyRow.enabled,
        }
      : null;

    // The clock starts on arrival, not on assignment. Starting it at assignment
    // would let an unrouted lead sit forever without ever being late.
    //
    // The hours are read from settings rather than taken from the constant:
    // when the office is open is a business decision, not a deploy. An
    // unconfigured environment gets `DEFAULT_BUSINESS_HOURS` back, so this is
    // the same deadline it computed before. `activeBusinessHours` never throws
    // — nothing on the public contact form's path may fail over a settings row.
    const due = dueAt(policy, now, await activeBusinessHours());

    const lead = await prisma.lead.create({
      data: {
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        source: input.source ?? null,
        stage: "new",
        ownerId: decision.ownerId,
        teamId: decision.teamId,
        routedByRuleId: decision.ruleId,
        subject: input.subject ?? null,
        curriculum: input.curriculum ?? null,
        city: input.city ?? null,
        language: input.language ?? null,
        value: input.value ?? null,
        currency: input.currency ?? "INR",
        slaPolicyId: policy?.id ?? null,
        slaDueAt: due,
      },
      select: { id: true },
    });

    // Attributed to the rule, never to a person: nobody chose this, and an
    // audit trail that names a human for an automated assignment is a lie the
    // next reader has to untangle.
    await prisma.auditLog
      .create({
        data: {
          actorId: null,
          action: decision.ownerId ? "lead.routed" : "lead.unrouted",
          entityType: "Lead",
          entityId: lead.id,
          metadata: {
            sourceType: input.sourceType,
            sourceId: input.sourceId,
            ruleId: decision.ruleId,
            strategy: decision.strategy,
            ownerId: decision.ownerId,
            reason: decision.reason,
            slaDueAt: due?.toISOString() ?? null,
          },
        },
      })
      // An audit row that fails must not undo a correctly routed lead. The
      // routing is the product; the record of it is important but secondary.
      .catch(() => undefined);

    // Not awaited: rules must not slow the public form. emitEvent never rejects.
    void emitEvent("lead.created", "Lead", lead.id, {
      id: lead.id,
      stage: "new",
      source: input.source ?? null,
      sourceType: input.sourceType,
      subject: input.subject ?? null,
      city: input.city ?? null,
      ownerId: decision.ownerId,
    }, input.parentRunId ?? null);

    return {
      leadId: lead.id,
      ownerId: decision.ownerId,
      ruleId: decision.ruleId,
      slaDueAt: due,
      reason: decision.reason,
      created: true,
    };
  } catch (error) {
    // Swallowed on purpose — see the module comment. The caller has already
    // persisted the intake row; this only decides who looks at it.
    return {
      leadId: null,
      ownerId: null,
      ruleId: null,
      slaDueAt: null,
      reason: error instanceof Error ? `ingest failed: ${error.message}` : "ingest failed",
      created: false,
    };
  }
}

/**
 * Stop the clock.
 *
 * Called when an operator first replies. Writes `firstResponseAt` only if it is
 * still null, so a second reply does not move the measured response time.
 */
export async function recordFirstResponse(leadId: string, at: Date = new Date()): Promise<boolean> {
  const updated = await prisma.lead.updateMany({
    where: { id: leadId, firstResponseAt: null },
    data: { firstResponseAt: at },
  });
  return updated.count > 0;
}
