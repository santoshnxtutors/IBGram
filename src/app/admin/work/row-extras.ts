import "server-only";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

import type { StaffContext } from "../_lib/access";
import { scopeWhere, withScope } from "../_lib/scope";

/**
 * What a row on "My work today" carries besides the item itself: its comments
 * and proof, and — for an open call — the number to ring.
 *
 * Its own module because a `page.tsx` may export nothing but route exports.
 */

export type WorkCommentRow = {
  id: string;
  workItemId: string;
  authorLabel: string;
  body: string;
  attachmentKey: string | null;
  attachmentName: string | null;
  createdAt: Date;
};

/** Newest comments across the day list; a day list is short, so one bound covers it. */
const COMMENT_LIMIT = 200;

/**
 * Comments per item, oldest first, or null before the phase15 migration (the
 * page then offers no comment control rather than one that always fails).
 */
export async function loadComments(itemIds: readonly string[]): Promise<Map<string, WorkCommentRow[]> | null> {
  if (!(await tableReady("WorkComment"))) return null;
  const byItem = new Map<string, WorkCommentRow[]>();
  if (itemIds.length === 0) return byItem;

  const rows = await prisma.workComment.findMany({
    where: { workItemId: { in: [...itemIds] } },
    orderBy: { createdAt: "desc" },
    take: COMMENT_LIMIT,
    select: {
      id: true,
      workItemId: true,
      authorLabel: true,
      body: true,
      attachmentKey: true,
      attachmentName: true,
      createdAt: true,
    },
  });
  for (const row of rows.reverse()) {
    const list = byItem.get(row.workItemId) ?? [];
    list.push(row);
    byItem.set(row.workItemId, list);
  }
  return byItem;
}

/** Who to ring, as the reveal allow-list names them (see reveal-actions.ts). */
export type CallTarget = {
  subjectType: "lead" | "tutor" | "jobApplication" | "student";
  subjectId: string;
  phone: string;
};

type CallItem = {
  id: string;
  type: string;
  status: string;
  leadId: string | null;
  subjectType: string | null;
  subjectId: string | null;
};

const unique = (values: Array<string | null>): string[] => [...new Set(values.filter((v): v is string => !!v))];

/**
 * The phone number behind each open call, resolved through the lead's intake
 * row (or a tutor named directly as the subject).
 *
 * The number is for the server to render: unmasked only for people who may
 * read contact details, masked behind an audited reveal for everyone else. A
 * call whose person has no number on file simply gets no call control.
 */
export async function loadCallTargets(
  items: readonly CallItem[],
  // Leads are read inside the viewer's reach, as on the demand desk: a call on
  // your list about a lead you cannot see gets no number either.
  viewer: Pick<StaffContext, "scopes" | "staffId" | "reach">,
): Promise<Map<string, CallTarget>> {
  const calls = items.filter((item) => item.type === "call" && item.status === "open");
  const targets = new Map<string, CallTarget>();
  if (calls.length === 0) return targets;

  const leadIdOf = (item: CallItem) => item.leadId ?? (item.subjectType === "Lead" ? item.subjectId : null);
  const leadIds = unique(calls.map(leadIdOf));
  const leads = leadIds.length
    ? await prisma.lead.findMany({
        where: withScope({ id: { in: leadIds } }, scopeWhere(viewer, "demand")),
        select: { id: true, sourceType: true, sourceId: true },
      })
    : [];
  const leadById = new Map(leads.map((lead) => [lead.id, lead]));

  // Where each call's person lives: an intake table and a row id.
  const sources = new Map<string, { table: string; id: string }>();
  for (const item of calls) {
    const leadId = leadIdOf(item);
    const lead = leadId ? leadById.get(leadId) : undefined;
    if (lead) sources.set(item.id, { table: lead.sourceType, id: lead.sourceId });
    else if (item.subjectType === "Tutor" && item.subjectId) sources.set(item.id, { table: "Tutor", id: item.subjectId });
  }
  const idsFor = (table: string) => unique([...sources.values()].filter((s) => s.table === table).map((s) => s.id));

  const [contacts, tutors, applications, demos] = await Promise.all([
    idsFor("ContactLead").length
      ? prisma.contactLead.findMany({ where: { id: { in: idsFor("ContactLead") } }, select: { id: true, phone: true } })
      : [],
    idsFor("Tutor").length
      ? prisma.tutor.findMany({ where: { id: { in: idsFor("Tutor") } }, select: { id: true, phone: true } })
      : [],
    idsFor("JobApplication").length
      ? prisma.jobApplication.findMany({
          where: { id: { in: idsFor("JobApplication") } },
          select: { id: true, phone: true },
        })
      : [],
    // A demo request holds no number of its own; the student's profile does.
    idsFor("DemoRequest").length
      ? prisma.demoRequest.findMany({
          where: { id: { in: idsFor("DemoRequest") } },
          select: { id: true, student: { select: { studentProfile: { select: { id: true, phone: true } } } } },
        })
      : [],
  ]);

  const found = new Map<string, Omit<CallTarget, "phone"> & { phone: string | null }>();
  for (const row of contacts) found.set(`ContactLead:${row.id}`, { subjectType: "lead", subjectId: row.id, phone: row.phone });
  for (const row of tutors) found.set(`Tutor:${row.id}`, { subjectType: "tutor", subjectId: row.id, phone: row.phone });
  for (const row of applications) {
    found.set(`JobApplication:${row.id}`, { subjectType: "jobApplication", subjectId: row.id, phone: row.phone });
  }
  for (const row of demos) {
    const profile = row.student.studentProfile;
    if (profile) found.set(`DemoRequest:${row.id}`, { subjectType: "student", subjectId: profile.id, phone: profile.phone });
  }

  for (const [itemId, source] of sources) {
    const target = found.get(`${source.table}:${source.id}`);
    if (target?.phone?.trim()) targets.set(itemId, { ...target, phone: target.phone.trim() });
  }
  return targets;
}

/** Digits and a leading plus: what a `tel:` link dials. */
export function dialable(phone: string): string {
  const trimmed = phone.trim();
  return (trimmed.startsWith("+") ? "+" : "") + trimmed.replace(/\D/g, "");
}
