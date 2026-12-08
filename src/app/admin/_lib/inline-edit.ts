import "server-only";

import { prisma } from "@/lib/db";
import { requireCapability, requireConfirmed } from "./access";
import { mutate } from "./audit";
import { requiresReason, type Capability } from "./capabilities";
import { inTerritory } from "./record-scope";

/**
 * Inline editing: what one cell of the ledger is allowed to change.
 *
 * The registry is the security boundary, for the same reason `bulk-actions.ts`
 * has one. A server action's arguments come from the browser, so the client
 * sends only a registry key, a row id and a value; the capability, the Prisma
 * model, the column, the legal values and the length cap are all read from
 * here. If the client named the model or the column, one editable status cell
 * would be a request to write any column of any table with whatever capability
 * the caller happened to hold.
 *
 * Registering a field is therefore the deliberate act of making it editable
 * from a table row, and the list is short on purpose: a cell edit has no
 * preview and no confirmation step, so it is only the right affordance for a
 * change an operator would otherwise make by opening the record and pressing
 * save.
 */

export class InlineEditRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InlineEditRefusedError";
  }
}

export type InlineFieldDef = {
  label: string;
  /** Ledger surface, for the audit metadata. */
  surface: string;
  /** Audit entity type, e.g. "ContactLead". */
  entityType: string;
  /** Prisma delegate name. Never taken from the request. */
  model: string;
  /** The one column this key writes. Never taken from the request. */
  field: string;
  type: "enum" | "text";
  /** For an enum: the only values that may be written. */
  options?: ReadonlyArray<{ value: string; label: string }>;
  capability: Capability;
  /** For text: the cap, matched to whatever the record's own form allows. */
  maxLength?: number;
  /**
   * The surface's always-on scope, ANDed into the pre-image read. Without
   * `deletedAt: null` here, a crafted request could edit a soft-deleted tutor
   * that no list has shown for months.
   */
  scopeWhere?: Record<string, unknown>;
};

/**
 * Declared here rather than derived from `surfaces.ts`.
 *
 * The surface registry publishes the values a column can be *filtered* by,
 * which is a different question from the values it may be *written* to. This
 * list is the write allow-list, and it fails safe: a status added to the Prisma
 * enum but not added here cannot be set from a cell until somebody says so.
 */
const LEAD_STATUSES = [
  { value: "new", label: "New" },
  { value: "reviewing", label: "Reviewing" },
  { value: "contacted", label: "Contacted" },
  { value: "closed", label: "Closed" },
  { value: "spam", label: "Spam" },
] as const;

const TUTOR_STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
] as const;

const FIELDS: Record<string, InlineFieldDef> = {
  "lead.status": {
    label: "Lead status",
    surface: "leads",
    entityType: "ContactLead",
    model: "contactLead",
    field: "status",
    type: "enum",
    options: LEAD_STATUSES,
    capability: "leads.manage",
  },
  "lead.notes": {
    label: "Internal notes",
    surface: "leads",
    entityType: "ContactLead",
    model: "contactLead",
    field: "adminNotes",
    type: "text",
    capability: "leads.manage",
    // The same cap the lead's own PATCH route enforces. A different number
    // here would mean a note saved on the record page could not be edited from
    // the row it belongs to.
    maxLength: 4000,
  },
  "tutor.status": {
    label: "Tutor status",
    surface: "tutors",
    entityType: "Tutor",
    model: "tutor",
    field: "status",
    type: "enum",
    options: TUTOR_STATUSES,
    capability: "tutors.edit",
    scopeWhere: { deletedAt: null },
  },
};

/** `Object.hasOwn`, because `FIELDS["__proto__"]` is truthy on a plain object. */
function defFor(key: unknown): InlineFieldDef {
  if (typeof key !== "string" || !Object.hasOwn(FIELDS, key)) {
    throw new InlineEditRefusedError("That is not a field this console edits in place.");
  }
  return FIELDS[key]!;
}

/** Non-throwing lookup, for a surface deciding whether to render an editable cell. */
export function inlineField(key: string | null | undefined): InlineFieldDef | null {
  if (!key || !Object.hasOwn(FIELDS, key)) return null;
  return FIELDS[key] ?? null;
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

type EditDelegate = {
  findFirst(args: unknown): Promise<Record<string, unknown> | null>;
  update(args: unknown): Promise<Record<string, unknown>>;
};

function delegateFor(tx: Tx, model: string): EditDelegate {
  const delegate = (tx as unknown as Record<string, EditDelegate | undefined>)[model];
  if (!delegate) {
    throw new InlineEditRefusedError(`The ${model} list cannot be edited in place on this build.`);
  }
  return delegate;
}

/**
 * The value that will actually be written, or a refusal.
 *
 * An enum is checked against the registry's own option list — not against the
 * Prisma enum, which would accept anything the schema happens to allow. Text is
 * trimmed and capped; an empty box stores an empty string rather than being
 * refused, because clearing a note is a legitimate edit.
 */
function valueFor(def: InlineFieldDef, raw: unknown): string {
  if (typeof raw !== "string") {
    throw new InlineEditRefusedError(`${def.label} needs a value.`);
  }

  if (def.type === "enum") {
    if (!def.options?.some((option) => option.value === raw)) {
      throw new InlineEditRefusedError(`"${raw}" is not a value ${def.label.toLowerCase()} accepts.`);
    }
    return raw;
  }

  const trimmed = raw.trim();
  // A text field with no declared cap gets a conservative one rather than an
  // unbounded write: the value arrives from the browser.
  const cap = def.maxLength ?? 500;
  if (trimmed.length > cap) {
    throw new InlineEditRefusedError(
      `${def.label} is ${trimmed.length.toLocaleString("en-IN")} characters, which is longer than the ${cap.toLocaleString(
        "en-IN",
      )} this field holds.`,
    );
  }
  return trimmed;
}

/**
 * Edit one field of one record, audited.
 *
 * Gated before the value is looked at, so the refusal a caller sees cannot
 * depend on — or reveal — what they asked for. Reason-gated capabilities demand
 * a written reason; a status move on a lead does not, which is the point of
 * reading the requirement from the capability model instead of restating it
 * here.
 *
 * @returns the value as stored, so the cell can settle on it.
 */
export async function editInline(input: {
  key: string;
  id: string;
  value: string;
  reason?: string;
}): Promise<string> {
  const def = defFor(input.key);
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";

  const ctx = requiresReason(def.capability)
    ? await requireConfirmed(def.capability, reason)
    : await requireCapability(def.capability);

  const value = valueFor(def, input.value);

  const id = input.id;
  if (typeof id !== "string" || id.length === 0 || id.length > 64) {
    throw new InlineEditRefusedError("Which record should change?");
  }
  if (!(await inTerritory(ctx, def.model === "tutor" ? "tutor" : "lead", id))) {
    throw new InlineEditRefusedError("That record no longer exists.");
  }

  // `mutate()` reads `before` only after `run()` has resolved, so the pre-image
  // is read inside the same transaction as the write and assigned in here.
  // Reading it before the transaction opened would record a value another
  // writer may already have replaced.
  const before: Record<string, unknown> = {};

  const after = await mutate({
    action: `inline.${input.key}`,
    entityType: def.entityType,
    entityId: id,
    reason: reason || undefined,
    before,
    metadata: { surface: def.surface, field: def.field },
    run: async (tx) => {
      const delegate = delegateFor(tx, def.model);

      // findFirst, not findUnique: it takes the surface's scope alongside the
      // id, so a record the list would never show is "gone" rather than
      // editable.
      const row = await delegate.findFirst({
        where: { id, ...(def.scopeWhere ?? {}) },
        select: { [def.field]: true },
      });
      if (!row) throw new InlineEditRefusedError("That record no longer exists.");
      before[def.field] = row[def.field];

      // Only the one column is read and written, so the audit diff is the edit
      // and nothing a colleague changed on the same row in the meantime.
      return delegate.update({
        where: { id },
        data: { [def.field]: value },
        select: { [def.field]: true },
      });
    },
  });

  const stored = after[def.field];
  return typeof stored === "string" ? stored : stored == null ? "" : String(stored);
}
