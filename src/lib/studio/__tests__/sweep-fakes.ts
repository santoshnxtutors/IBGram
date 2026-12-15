import { PRESENCE_JOINED, PRESENCE_LEFT } from "../presence";

/**
 * What the two classroom alarms' tests share.
 *
 * `matches` applies a Prisma `where` to plain rows, so a test says which classes
 * the sweep finds and not how it asks: a class the query leaves out is one the
 * code after it never sees.
 */

type Row = Record<string, unknown>;

export function matches(row: Row, where: object): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === "AND") return filter.every((part: object) => matches(row, part));
    if (key === "OR") return filter.some((part: object) => matches(row, part));
    if (key === "NOT") return !matches(row, filter);
    return passes(row[key], filter);
  });
}

/** One column or relation against its filter. As in Postgres, a null is neither before nor after anything. */
function passes(value: unknown, filter: unknown): boolean {
  if (filter === null || typeof filter !== "object") return value === filter;
  if (filter instanceof Date) return value instanceof Date && value.getTime() === filter.getTime();
  return Object.entries(filter).every(([op, operand]) => {
    switch (op) {
      case "not":
        return value !== operand;
      case "in":
        return operand.includes(value);
      case "gt":
        return value !== null && (value as Date) > operand;
      case "gte":
        return value !== null && (value as Date) >= operand;
      case "lte":
        return value !== null && (value as Date) <= operand;
      case "some":
        return (value as Row[]).some((row) => matches(row, operand));
      case "none":
        return !(value as Row[]).some((row) => matches(row, operand));
      case "is":
        return value !== null && matches(value as Row, operand);
      default:
        // A to-one relation, filtered by its own columns.
        return value !== null && matches(value as Row, { [op]: operand });
    }
  });
}

export type PresenceRow = { roomId: string; actorUserId: string; kind: string; at: Date; payload: { sid: string } };

/** LiveKit's rows for one connection, still open unless it says when it closed. */
export function connection(roomId: string, from: Date, to?: Date, userId = "tutor-1"): PresenceRow[] {
  const payload = { sid: `${roomId}-${userId}-${from.toISOString()}` };
  const row = (kind: string, at: Date) => ({ roomId, actorUserId: userId, kind, at, payload });
  return [row(PRESENCE_JOINED, from), ...(to ? [row(PRESENCE_LEFT, to)] : [])];
}
