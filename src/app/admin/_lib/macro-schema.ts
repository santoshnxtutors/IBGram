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
  | { type: "addNote"; text: string };

export const MACRO_ACTION_TYPES = ["setField", "addNote"] as const;
export const MAX_MACRO_ACTIONS = 10;
export const MAX_NOTE_LENGTH = 2000;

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
    const definition = byKey.get(action.field);
    const label = definition?.label ?? action.field;
    const option = definition?.options?.find((candidate) => candidate.value === action.value);
    return `Set ${label} to ${option?.label ?? action.value}`;
  });
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
