"use client";

import { createContext } from "react";

import type { RemarkItem } from "@/lib/resources/remarks";
import type { ListItem } from "@/lib/resources/suite-dashboard";
import type { WritingItem } from "@/lib/resources/writing";

/** What the open course page knows of the student's own list and remarks (MyList.tsx fills it, Remarks.tsx reads it). */

export type Plan = Pick<ListItem, "remindAt" | "smart" | "step">;
export type Place = { kind: "question" | "topic"; ref: string; topic?: string | null; title: string; detail: string };
export type ListState = {
  slug: string;
  saved: ListItem[];
  mistakes: ListItem[];
  mistakesTotal: number;
  /** The student's remarks, by question. */
  remarks: ReadonlyMap<string, RemarkItem>;
  /** What the student wrote in the Concept Rooms, by place; null when it could not be read, so nothing is written over it. */
  writing: ReadonlyMap<string, WritingItem> | null;
  /** The time the course page opened: what is due does not flicker while the student works. */
  now: number;
  keep: (place: Place, plan: Plan) => void;
  drop: (kind: ListItem["kind"], ref: string) => void;
  replan: (item: ListItem, plan: Plan, done: boolean) => void;
  /** Null: the remark is taken away. */
  remark: (ref: string, item: RemarkItem | null) => void;
  /** Null: the writing is taken away. */
  write: (ref: string, item: WritingItem | null) => void;
  /** A question was marked. The same result counts once, however often its card is drawn. */
  tried: (ref: string, result: { got: number; max: number }) => void;
};

export const ListContext = createContext<ListState | null>(null);
