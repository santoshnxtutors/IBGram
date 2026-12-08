"use client";

import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef } from "react";

import { type HandState, type KeptDoubt, applyHand, foldSignals, replayHands } from "@/lib/studio/channel";

import { classroomSignalsAction } from "./actions";

/** A hand that moved live. */
export type HandMove = { identity: string; kind: "hand.raise" | "hand.lower"; at: number };

/**
 * Put back what a reload took away: the room's hands, and its doubts for
 * whoever asks for them.
 *
 * Both lived only in this browser's state, so a reload emptied them while
 * every one was kept in `StudioEvent`. The record is read once on arrival.
 * Hands that moved while the read was in flight are laid back on top of it,
 * so one is neither lost nor resurrected — which is why every live hand
 * change goes through the `moveHand` this returns.
 *
 * A read that fails changes nothing: the live view carries on as before.
 */
export function useKeptSignals(
  roomId: string,
  setHands: Dispatch<SetStateAction<HandState>>,
  onDoubts?: (doubts: KeptDoubt[]) => void,
): (move: HandMove) => void {
  /** Moves since the read started, or null once it landed. Touched only in handlers and effects. */
  const pending = useRef<HandMove[] | null>(null);

  const moveHand = useCallback(
    (move: HandMove) => {
      pending.current?.push(move);
      setHands((current) => applyHand(current, move.identity, move));
    },
    [setHands],
  );

  useEffect(() => {
    let current = true;
    pending.current = [];
    classroomSignalsAction({ roomId }).then(
      (rows) => {
        if (!current) return;
        const kept = foldSignals(rows);
        setHands(replayHands(kept.hands, pending.current ?? []));
        pending.current = null;
        onDoubts?.(kept.doubts);
      },
      () => {
        if (current) pending.current = null;
      },
    );
    return () => {
      current = false;
    };
  }, [roomId, setHands, onDoubts]);

  return moveHand;
}
