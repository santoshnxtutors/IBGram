import { WORK_TYPES, isWorkType, type WorkType } from "@/lib/work/queue";

import type { ScopeKind } from "./scope";
import type { SurfaceDefinition } from "./surfaces";

/**
 * What a macro is allowed to do, and the validator that decides.
 *
 * Kept free of `server-only`, Prisma and React so the validator can be reached
 * from a plain Node script and from a client component that previews a macro
 * before saving it — the same split that `password.ts` and
 * `admin-permissions.ts` exist for.
 *
 * `Macro.actions` is a Json column, so whatever is read back from it is
 * untrusted: a row written by an older version of this code, or edited
 * directly in the database, must not be able to set a field the surface never
 * published. Hence `parseMacroActions` validating on READ, not only on write.
 */

export type MacroAction =
  /** Set a published, filterable field to a literal value. */
  | { type: "setField"; field: string; value: string }
  /** Append a line to the surface's notes column. */
  | { type: "addNote"; text: string }
  /**
   * Email the record's own address an automation template. Sent once the
   * row's change has committed, through the volume guard; undo cannot unsend.
   */
  | { type: "email"; templateKey: string }
  /** Raise a piece of work about the record, owned by whoever runs the macro. */
  | { type: "createJob"; jobType: WorkType; title: string; dueInMinutes?: number }
  /** Take the record's lead on the demand desk: whoever runs the macro owns it. */
  | { type: "assignToMe" };

export const MACRO_ACTION_TYPES = ["setField", "addNote", "email", "createJob", "assignToMe"] as const;
/** The BulkOperation action a macro run is recorded under: `macro.run:<name>` (see runMacro). */
export const MACRO_RUN_PREFIX = "macro.run:";
export const MAX_MACRO_ACTIONS = 10;
export const MAX_NOTE_LENGTH = 2000;
export const MAX_JOB_TITLE_LENGTH = 160;
/** A job is due at most thirty days after the run. */
export const MAX_JOB_DUE_MINUTES = 30 * 24 * 60;
/** The shape of an `EmailTemplate.key` / built-in body key. */
const TEMPLATE_KEY = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

export class MacroError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MacroError";
  }
}

/**
 * Fields a macro may write, per surface.
 *
 * Deliberately NARROWER than the filterable fields: a macro should be able to
 * move a lead's status, not rewrite the email address it was submitted with.
 * A field must appear here AND be published by the surface to be writable.
 */
const WRITABLE_FIELDS: Record<string, readonly string[]> = {
  leads: ["status", "inquiryType"],
  tutors: ["status", "verified", "approved"],
  people: ["status", "jobTitle"],
};

/** The column an `addNote` action appends to, per surface. */
const NOTE_FIELD: Record<string, string> = {
  leads: "adminNotes",
  tutors: "about",
};

/** The column holding the record's own email address, per surface. */
const EMAIL_FIELD: Record<string, string> = {
  leads: "email",
  tutors: "email",
};

/**
 * Surfaces whose record has a demand-desk lead to own. A contact-form enquiry
 * is worked as the `Lead` it fed; a tutor has no owner at all.
 */
const ASSIGNABLE = new Set(["leads"]);

/**
 * The places a macro may be limited to, per surface: only kinds the surface
 * can actually be filtered by (`scopeWhere`). Any other kind would match no
 * row at all, so a macro limited by it could never run on anything.
 */
const SCOPE_KINDS_BY_SURFACE: Record<string, readonly ScopeKind[]> = {
  leads: ["city", "area"],
  tutors: ["country", "state", "city", "area"],
};

export function emailFieldFor(surface: SurfaceDefinition): string | null {
  return Object.hasOwn(EMAIL_FIELD, surface.key) ? EMAIL_FIELD[surface.key]! : null;
}

export function canAssignOn(surface: SurfaceDefinition): boolean {
  return ASSIGNABLE.has(surface.key);
}

export function macroScopeKindsFor(surface: SurfaceDefinition): readonly ScopeKind[] {
  return Object.hasOwn(SCOPE_KINDS_BY_SURFACE, surface.key) ? SCOPE_KINDS_BY_SURFACE[surface.key]! : [];
}

/**
 * A macro's optional territory limit, checked: both halves or neither, a kind
 * the surface can be filtered by, and a place written as its slug.
 */
export function parseMacroScope(
  surface: SurfaceDefinition,
  kind: unknown,
  ref: unknown,
): { scopeKind: ScopeKind; scopeRef: string } | null {
  const rawKind = typeof kind === "string" ? kind.trim() : "";
  const rawRef = typeof ref === "string" ? ref.trim().toLowerCase() : "";
  if (!rawKind && !rawRef) return null;
  const allowed = macroScopeKindsFor(surface);
  const scopeKind = allowed.find((candidate) => candidate === rawKind);
  if (!scopeKind) {
    throw new MacroError(
      allowed.length === 0
        ? `${surface.label} cannot be limited to a place.`
        : `Limit it by ${allowed.join(", ")}, or not at all.`,
    );
  }
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(rawRef)) {
    throw new MacroError(`Name the ${scopeKind} as its slug, like "gurgaon" or "dlf-phase-1".`);
  }
  return { scopeKind, scopeRef: rawRef };
}

export function writableFieldsFor(surface: SurfaceDefinition): string[] {
  const allowed = Object.hasOwn(WRITABLE_FIELDS, surface.key) ? WRITABLE_FIELDS[surface.key]! : [];
  const published = new Set(surface.filterFields.map((field) => field.key));
  // Both lists must agree, so adding a field to one place alone does not
  // quietly make it writable.
  return allowed.filter((field) => published.has(field));
}

export function noteFieldFor(surface: SurfaceDefinition): string | null {
  return Object.hasOwn(NOTE_FIELD, surface.key) ? NOTE_FIELD[surface.key]! : null;
}

/**
 * Validate and narrow raw JSON into MacroAction[].
 *
 * Throws MacroError with a readable message on write; callers reading an
 * existing row should use `safeParseMacroActions`, which drops bad actions
 * instead, so one corrupt row cannot take the macro menu down.
 */
export function parseMacroActions(raw: unknown, surface: SurfaceDefinition): MacroAction[] {
  if (!Array.isArray(raw)) throw new MacroError("A macro needs a list of actions.");
  if (raw.length === 0) throw new MacroError("A macro needs at least one action.");
  if (raw.length > MAX_MACRO_ACTIONS) {
    throw new MacroError(`A macro can hold at most ${MAX_MACRO_ACTIONS} actions.`);
  }

  const writable = new Set(writableFieldsFor(surface));
  const noteField = noteFieldFor(surface);
  const byKey = new Map(surface.filterFields.map((field) => [field.key, field]));

  return raw.map((entry, index) => {
    const position = `Action ${index + 1}`;
    if (!entry || typeof entry !== "object") throw new MacroError(`${position} is not an action.`);
    const action = entry as Record<string, unknown>;

    if (action.type === "addNote") {
      if (!noteField) throw new MacroError(`${position}: this surface has no notes column.`);
      const text = typeof action.text === "string" ? action.text.trim() : "";
      if (!text) throw new MacroError(`${position}: a note needs some text.`);
      if (text.length > MAX_NOTE_LENGTH) {
        throw new MacroError(`${position}: a note is limited to ${MAX_NOTE_LENGTH} characters.`);
      }
      return { type: "addNote", text };
    }

    if (action.type === "email") {
      if (!emailFieldFor(surface)) throw new MacroError(`${position}: these records have no email address.`);
      const templateKey = typeof action.templateKey === "string" ? action.templateKey.trim() : "";
      if (!TEMPLATE_KEY.test(templateKey)) throw new MacroError(`${position}: choose an email template.`);
      return { type: "email", templateKey };
    }

    if (action.type === "createJob") {
      const jobType = typeof action.jobType === "string" ? action.jobType : "";
      if (!isWorkType(jobType)) throw new MacroError(`${position}: choose what kind of work the job is.`);
      const title = typeof action.title === "string" ? action.title.trim() : "";
      if (!title) throw new MacroError(`${position}: a job needs a title.`);
      if (title.length > MAX_JOB_TITLE_LENGTH) {
        throw new MacroError(`${position}: a job title is limited to ${MAX_JOB_TITLE_LENGTH} characters.`);
      }
      const rawDue = action.dueInMinutes;
      if (rawDue === undefined || rawDue === null || rawDue === "") return { type: "createJob", jobType, title };
      const dueInMinutes = Number(rawDue);
      if (!Number.isInteger(dueInMinutes) || dueInMinutes < 1 || dueInMinutes > MAX_JOB_DUE_MINUTES) {
        throw new MacroError(`${position}: a job is due between 1 minute and 30 days after the run.`);
      }
      return { type: "createJob", jobType, title, dueInMinutes };
    }

    if (action.type === "assignToMe") {
      if (!canAssignOn(surface)) {
        throw new MacroError(`${position}: ${surface.label} have no owner, so a macro cannot assign one.`);
      }
      return { type: "assignToMe" };
    }

    if (action.type === "setField") {
      const field = typeof action.field === "string" ? action.field : "";
      if (!writable.has(field)) {
        throw new MacroError(`${position}: "${field || "(none)"}" is not a field a macro may set here.`);
      }
      const value = typeof action.value === "string" ? action.value : String(action.value ?? "");
      const definition = byKey.get(field);
      if (definition?.type === "enum" && definition.options) {
        const permitted = new Set(definition.options.map((option) => option.value));
        if (!permitted.has(value)) {
          throw new MacroError(`${position}: "${value}" is not a valid ${definition.label}.`);
        }
      }
      if (definition?.type === "boolean" && value !== "true" && value !== "false") {
        throw new MacroError(`${position}: ${definition.label} must be true or false.`);
      }
      return { type: "setField", field, value };
    }

    throw new MacroError(`${position}: unknown action type.`);
  });
}

/** Read-side: drop what no longer validates rather than failing the whole menu. */
export function safeParseMacroActions(raw: unknown, surface: SurfaceDefinition): MacroAction[] {
  if (!Array.isArray(raw)) return [];
  const out: MacroAction[] = [];
  for (const entry of raw) {
    try {
      out.push(...parseMacroActions([entry], surface));
    } catch {
      // A single stale action is skipped; the rest of the macro still runs.
    }
  }
  return out;
}

/**
 * The Prisma `data` a macro produces for one row.
 *
 * `existingNote` is passed in rather than read here so the caller can do it
 * inside the same transaction as the write, which is what keeps two operators
 * running the same macro from overwriting each other's note.
 */
export function macroToData(
  actions: readonly MacroAction[],
  surface: SurfaceDefinition,
  existingNote: string | null,
  stamp: string,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const noteField = noteFieldFor(surface);
  const byKey = new Map(surface.filterFields.map((field) => [field.key, field]));

  for (const action of actions) {
    if (action.type === "setField") {
      const definition = byKey.get(action.field);
      data[action.field] =
        definition?.type === "boolean"
          ? action.value === "true"
          : definition?.type === "number"
            ? Number(action.value)
            : action.value;
      continue;
    }
    if (action.type === "addNote" && noteField) {
      const line = `${stamp} ${action.text}`;
      data[noteField] = existingNote ? `${existingNote}\n${line}` : line;
    }
  }
  return data;
}

/** One-line summary for the menu and the audit row. */
export function describeMacro(
  actions: readonly MacroAction[],
  surface: SurfaceDefinition,
): string[] {
  const byKey = new Map(surface.filterFields.map((field) => [field.key, field]));
  return actions.map((action) => {
    if (action.type === "addNote") return `Add a note: "${truncate(action.text, 60)}"`;
    if (action.type === "email") return `Email "${action.templateKey}" to the record's address`;
    if (action.type === "assignToMe") return "Assign to whoever runs it";
    if (action.type === "createJob") {
      const kind = WORK_TYPES.find((entry) => entry.value === action.jobType)?.label ?? action.jobType;
      const due = action.dueInMinutes ? `, due in ${describeMinutes(action.dueInMinutes)}` : "";
      return `Raise a ${kind.toLowerCase()} job: "${truncate(action.title, 60)}"${due}`;
    }
    const definition = byKey.get(action.field);
    const label = definition?.label ?? action.field;
    const option = definition?.options?.find((candidate) => candidate.value === action.value);
    return `Set ${label} to ${option?.label ?? action.value}`;
  });
}

function describeMinutes(minutes: number): string {
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} day${minutes === 24 * 60 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
