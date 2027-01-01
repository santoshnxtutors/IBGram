import type { Board } from "./board";

export type State = Readonly<Record<string, number>>;

/**
 * One picture of a deeper page. Everything follows from the numbers the student set (`s`) and the ones they set
 * before (`seen`, oldest first, the last is now), so a picture can be tested without a screen.
 */
export type Scene = {
  /** Numbers the picture needs and no control gives. */
  start?: State;
  /** What a button does; null when it cannot be pressed now. */
  act?: (s: State, does: string) => State | null;
  /** What goes into the gaps of the texts. */
  values?: (s: State, seen: readonly State[]) => Record<string, string>;
  /** Which of the page's lines is true now. */
  say?: (s: State, seen: readonly State[]) => string;
  /** They have seen what the page is about. */
  found?: (seen: readonly State[]) => boolean;
  /** A number the picture glides to instead of jumping. */
  glide?: (s: State) => number;
  /** For a page of questions: `s.n` answers are open, and `s.k` is the question being read. */
  draw: (s: State, seen: readonly State[], glide: number) => Board;
};
