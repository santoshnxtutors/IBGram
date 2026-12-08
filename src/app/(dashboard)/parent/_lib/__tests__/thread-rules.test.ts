import { describe, expect, it } from "vitest";

import { chatParents, type FamilyMemberRow, type FamilyRow } from "@/lib/student/family";

import {
  arrange,
  CLOSED,
  LAPSED,
  parentThreadContextId,
  parseParentThreadContext,
  threadKey,
  type Pair,
  type RawThread,
} from "../thread-rules";

/**
 * Who may write to whom about which child (the family `chat` grant, read from
 * the child's side), and how each side's threads are laid out.
 */

const NOW = Date.UTC(2026, 11, 8, 10);
const DAY = 86_400_000;

const member = (over: Partial<FamilyMemberRow>): FamilyMemberRow => ({
  familyId: "fam-1",
  userId: "par-1",
  role: "parent",
  joinedAt: NOW - 30 * DAY,
  leftAt: null,
  ...over,
});

const family = (members: FamilyMemberRow[]): FamilyRow => ({ id: "fam-1", name: "The Mehtas", members });
const CHILD = member({ userId: "stu-1", role: "student", displayName: "Aarav Mehta" });

describe("chatParents", () => {
  it("names only parents the child shared their messages with", () => {
    const families = [
      family([
        CHILD,
        member({ userId: "par-1", permissions: { chat: true }, displayName: "Neha Mehta" }),
        member({ userId: "par-2", permissions: {} }),
        member({ userId: "par-3", permissions: { chat: true }, leftAt: NOW - DAY }),
      ]),
    ];
    expect(chatParents(families, "stu-1", NOW)).toEqual([{ userId: "par-1", name: "Neha Mehta" }]);
  });

  it("names nobody for a child who has left the household", () => {
    const families = [family([{ ...CHILD, leftAt: NOW - DAY }, member({ userId: "par-1", permissions: { chat: true } })])];
    expect(chatParents(families, "stu-1", NOW)).toEqual([]);
  });
});

describe("threadKey", () => {
  it("puts the sender on the side they write from", () => {
    expect(threadKey("parent", "par-1", "tut-u", "stu-1")).toEqual({ parentId: "par-1", tutorUserId: "tut-u", childId: "stu-1" });
    expect(threadKey("tutor", "tut-u", "par-1", "stu-1")).toEqual({ parentId: "par-1", tutorUserId: "tut-u", childId: "stu-1" });
  });

  it("refuses anything that is not three different people", () => {
    expect(threadKey("parent", "par-1", "par-1", "stu-1")).toBeNull();
    expect(threadKey("tutor", "tut-u", "par-1", "tut-u")).toBeNull();
    expect(threadKey("parent", "par-1", "", "stu-1")).toBeNull();
  });

  it("round-trips through the thread's context id", () => {
    const key = { parentId: "par-1", tutorUserId: "tut-u", childId: "stu-1" };
    expect(parseParentThreadContext(parentThreadContextId(key))).toEqual(key);
    expect(parseParentThreadContext("stu-1:tut-u")).toBeNull();
    expect(parseParentThreadContext(null)).toBeNull();
  });
});

describe("arrange", () => {
  const key = (parentId: string, childId = "stu-1") => ({ parentId, tutorUserId: "tut-u", childId });
  const pair = (parentId: string, otherName: string): Pair => ({ key: key(parentId), otherName, childName: "Aarav" });
  const thread = (parentId: string, over: Partial<RawThread> = {}): RawThread => ({
    id: `t-${parentId}`,
    status: "active",
    contextId: parentThreadContextId(key(parentId)),
    messages: [
      { id: "m2", senderId: parentId, body: "Is Thursday still on?", createdAt: new Date(NOW - 60_000) },
      { id: "m1", senderId: "tut-u", body: "Hello", createdAt: new Date(NOW - 3_600_000) },
    ],
    ...over,
  });

  it("opens allowed threads for reply, keeps lapsed ones readable, and offers the rest to start", () => {
    const { lines, startable } = arrange(
      "tut-u",
      "tutor",
      [pair("par-1", "Neha"), pair("par-2", "Rohan")],
      [thread("par-1"), thread("par-9"), thread("par-1-closed", { contextId: parentThreadContextId(key("par-5")), status: "closed" })],
      new Map([["par-9", "Old Parent"]]),
    );

    const byParent = new Map(lines.map((line) => [line.otherId, line]));
    expect(byParent.get("par-1")).toMatchObject({ otherName: "Neha", childName: "Aarav", closedReason: null, awaitingYou: true });
    expect(byParent.get("par-1")?.messages.map((message) => [message.id, message.mine])).toEqual([
      ["m1", true],
      ["m2", false],
    ]);
    // Consent withdrawn: still readable, both people wrote it, but no reply box.
    expect(byParent.get("par-9")).toMatchObject({ otherName: "Old Parent", closedReason: LAPSED });
    // Not in the allowed list either, so it reads as lapsed before it reads as closed.
    expect(byParent.get("par-5")?.closedReason).toBe(LAPSED);

    expect(startable).toEqual([{ otherId: "par-2", otherName: "Rohan", childId: "stu-1", childName: "Aarav" }]);
  });

  it("says a thread operations closed is closed, and never shows somebody else's thread", () => {
    const { lines } = arrange(
      "tut-u",
      "tutor",
      [pair("par-1", "Neha")],
      [thread("par-1", { status: "closed" }), thread("par-2", { contextId: "stu-1:other-tutor:par-2" })],
      new Map(),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.closedReason).toBe(CLOSED);
  });

  it("is the same layout from the parent's side, newest conversation first", () => {
    const parentPairs: Pair[] = [
      { key: key("par-1"), otherName: "Priya (Physics)", childName: "Aarav" },
      { key: { ...key("par-1"), tutorUserId: "tut-2" }, otherName: "Karan (Maths)", childName: "Aarav" },
    ];
    const older = {
      id: "t-old",
      status: "active",
      contextId: parentThreadContextId({ ...key("par-1"), tutorUserId: "tut-2" }),
      messages: [{ id: "x", senderId: "par-1", body: "Thanks", createdAt: new Date(NOW - 5 * DAY) }],
    };
    const { lines, startable } = arrange("par-1", "parent", parentPairs, [older, thread("par-1")], new Map());

    expect(lines.map((line) => line.otherName)).toEqual(["Priya (Physics)", "Karan (Maths)"]);
    expect(lines[1]?.awaitingYou).toBe(false);
    expect(startable).toEqual([]);
  });
});
