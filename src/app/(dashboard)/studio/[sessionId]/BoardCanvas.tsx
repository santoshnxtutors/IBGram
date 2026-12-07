"use client";

import { Excalidraw } from "@excalidraw/excalidraw";
// Excalidraw does not inject its own stylesheet; `Board.tsx` says what a
// board looks like without it.
import "@excalidraw/excalidraw/index.css";

import { validateEmbeddable } from "@/lib/studio/board";

/**
 * One saved board, read-only.
 *
 * A module of its own so `BoardStill` can load it through `next/dynamic`:
 * Excalidraw and its stylesheet are about a megabyte, and a student's
 * homework list must not download that for a board nobody opens.
 *
 * View mode keeps pan and zoom, which a dense page of working needs on a
 * phone, and removes every tool that could change what was drawn.
 */
export default function BoardCanvas({ elements }: { elements: readonly unknown[] }) {
  return (
    <Excalidraw
      initialData={{ elements: elements as never, scrollToContent: true }}
      viewModeEnabled
      zenModeEnabled
      // A saved board can hold an embed any peer put there; only the same
      // short list the live board allows is rendered.
      validateEmbeddable={validateEmbeddable}
      theme="light"
      UIOptions={{
        canvasActions: {
          changeViewBackgroundColor: false,
          clearCanvas: false,
          loadScene: false,
          saveToActiveFile: false,
          toggleTheme: false,
        },
      }}
    />
  );
}
