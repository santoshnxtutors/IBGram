import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { toPrismaWhere } from "../../_ui/ledger-filters";
import { SURFACES } from "../surfaces";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

/**
 * Every `nullable` flag in a filter allow-list must match the column.
 *
 * `FilterField.nullable` is read by exactly two operators — `empty` and
 * `notEmpty` — and it is hand-maintained in two registries, which is to say it
 * drifts. Both directions are already-shipped bugs, not hypotheticals:
 *
 *   **Marked nullable, column is NOT NULL.** `empty` compiles a `{ column:
 *   null }` branch and Prisma refuses it outright ("Unknown argument `email`"),
 *   so the page 500s. `people.email` shipped this way: `User.email` is
 *   `String @unique`, and `/admin/people?f=email:empty` threw.
 *
 *   **Unmarked, column is nullable.** `empty` compiles only the `""` branch and
 *   silently misses every NULL row; `notEmpty` drops the clause altogether and
 *   matches a WIDER set than the operator asked for. On a ledger that is a
 *   wrong count. Behind "select all matching" it is a bulk write over rows
 *   nobody saw.
 *
 * So the flag is checked against `schema.prisma` itself rather than against a
 * second hand-written list. The previous attempt at this was "measured from the
 * schema" by eye and still got three fields wrong — `people.email`,
 * `tutors.subject` and `tutors.city` — which is the argument for a test.
 */

type SchemaField = {
  name: string;
  type: string;
  optional: boolean;
  list: boolean;
};

/**
 * A deliberately small Prisma schema reader: model blocks, and for each one the
 * scalar/relation fields with their optionality.
 *
 * Not `@prisma/internals`'s real parser — that is a heavy dependency to pull
 * into a unit test, and the three facts needed here (name, type, `?`) are the
 * least ambiguous part of the grammar.
 */
function parseSchema(source: string): Map<string, Map<string, SchemaField>> {
  const models = new Map<string, Map<string, SchemaField>>();
  const modelBlocks = source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm);

  for (const block of modelBlocks) {
    const name = block[1]!;
    const fields = new Map<string, SchemaField>();

    for (const rawLine of block[2]!.split("\n")) {
      const line = rawLine.trim();
      // Comments, attributes and blank lines carry no field.
      if (!line || line.startsWith("//") || line.startsWith("///") || line.startsWith("@@")) continue;

      const match = /^(\w+)\s+(\w+)(\[\])?(\?)?/.exec(line);
      if (!match) continue;

      fields.set(match[1]!, {
        name: match[1]!,
        type: match[2]!,
        list: Boolean(match[3]),
        optional: Boolean(match[4]),
      });
    }

    models.set(name, fields);
  }

  return models;
}

const SCHEMA = parseSchema(
  readFileSync(path.join(process.cwd(), "database/prisma/schema.prisma"), "utf8"),
);

/** Quantifiers and list operators are Prisma syntax, not columns. */
const PATH_OPERATORS = new Set(["some", "every", "none", "is", "isNot", "has", "hasEvery", "hasSome"]);

/**
 * Walk a dotted filter path to the column it finally reads.
 *
 * Returns the leaf field, or a reason it could not be resolved — which the
 * caller treats as a failure rather than a skip, because an unresolvable path
 * is itself a filter that cannot work.
 */
function resolveLeaf(
  model: string,
  filterKey: string,
  filterPath: string | undefined,
): { field: SchemaField } | { error: string } {
  const segments = (filterPath ?? filterKey).split(".");
  let current = model;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const fields = SCHEMA.get(current);
    if (!fields) return { error: `no model "${current}" in schema.prisma` };

    const field = fields.get(segment);
    if (!field) {
      // `subjects.has` — the operator follows the column, so the column we
      // already walked onto is the leaf.
      if (PATH_OPERATORS.has(segment) && index > 0) continue;
      return { error: `no column "${segment}" on ${current}` };
    }

    const isRelation = SCHEMA.has(field.type);
    if (!isRelation) {
      // A scalar: everything after it is operator syntax.
      const rest = segments.slice(index + 1);
      const stray = rest.filter((part) => !PATH_OPERATORS.has(part));
      if (stray.length > 0) return { error: `"${stray[0]}" is not an operator after ${field.name}` };
      return { field };
    }

    current = field.type;
  }

  return { error: `path "${filterPath ?? filterKey}" ends on a relation, not a column` };
}

/**
 * A `String[]` column is never null — Postgres stores an empty array — so the
 * flag must be absent even though the element type is a string.
 */
function expectedNullable(field: SchemaField): boolean {
  return field.optional && !field.list;
}

describe("the surface registry's nullable flags match the database", () => {
  for (const [key, surface] of Object.entries(SURFACES)) {
    describe(key, () => {
      it("names a model that exists", () => {
        expect(SCHEMA.has(surface.entityType), `${surface.entityType} should be a Prisma model`).toBe(
          true,
        );
      });

      for (const field of surface.filterFields) {
        it(`${field.key} is declared with the right nullability`, () => {
          const resolved = resolveLeaf(surface.entityType, field.key, field.path);
          if ("error" in resolved) throw new Error(`${key}.${field.key}: ${resolved.error}`);

          expect(
            Boolean(field.nullable),
            `${key}.${field.key} -> ${surface.entityType}.${resolved.field.name} is ` +
              `${resolved.field.optional ? "nullable" : "NOT NULL"} in schema.prisma`,
          ).toBe(expectedNullable(resolved.field));
        });
      }
    });
  }
});

describe("the export registry's nullable flags match the database", () => {
  it("every export surface's filter fields agree with schema.prisma", async () => {
    const { EXPORT_SURFACES } = await import("../export");

    const problems: string[] = [];

    for (const [key, surface] of Object.entries(EXPORT_SURFACES)) {
      // The registry stores the Prisma delegate name ("contactLead"); the
      // schema names the model ("ContactLead").
      const model = surface.model.charAt(0).toUpperCase() + surface.model.slice(1);
      if (!SCHEMA.has(model)) {
        problems.push(`${key}: no model "${model}" in schema.prisma`);
        continue;
      }

      for (const field of surface.fields) {
        const resolved = resolveLeaf(model, field.key, field.path);
        if ("error" in resolved) {
          problems.push(`${key}.${field.key}: ${resolved.error}`);
          continue;
        }
        const want = expectedNullable(resolved.field);
        if (Boolean(field.nullable) !== want) {
          problems.push(
            `${key}.${field.key} -> ${model}.${resolved.field.name} is ` +
              `${resolved.field.optional ? "nullable" : "NOT NULL"}, so nullable should be ` +
              `${want ? "true" : "absent"}`,
          );
        }
      }
    }

    expect(problems).toEqual([]);
  });
});

/**
 * The shapes the two operators compile to, pinned against what Prisma accepts.
 *
 * Verified by running each one as a real `count()` against the live database
 * before this test was written; what the test holds is that the compiler keeps
 * emitting those shapes and no others. The rejected shapes are named so a
 * refactor back to them fails here rather than in production:
 *
 *   `{ in: [null, ""] }`    -> "Expected ListStringFieldRefInput or Null"
 *   `{ column: null }`      -> "Unknown argument" on a NOT NULL column
 */
describe("the emptiness operators compile to shapes Prisma accepts", () => {
  const leads = SURFACES.leads!.filterFields;
  const compile = (key: string, op: "empty" | "notEmpty") =>
    JSON.stringify(toPrismaWhere([{ key, op }], leads));

  it("never puts null inside in/notIn", () => {
    for (const key of ["phone", "name", "createdAt"]) {
      for (const op of ["empty", "notEmpty"] as const) {
        const shape = compile(key, op);
        expect(shape, `${key}:${op}`).not.toContain('"in":[null');
        expect(shape, `${key}:${op}`).not.toContain('"notIn":[null');
      }
    }
  });

  it("only offers a null branch where the column has one", () => {
    // ContactLead.phone is String? — the null branch belongs.
    expect(compile("phone", "empty")).toContain("null");
    // ContactLead.name is String — the "" branch only, or Prisma refuses it.
    expect(compile("name", "empty")).not.toContain("null");
  });
});
