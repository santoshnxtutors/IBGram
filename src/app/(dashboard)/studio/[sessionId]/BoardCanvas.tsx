"use client";

import { useCallback, useEffect, useState } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
// Excalidraw does not inject its own stylesheet; `Board.tsx` says what a
// board looks like without it.
import "@excalidraw/excalidraw/index.css";

import { type BoardElement, validateEmbeddable } from "@/lib/studio/board";
import { PAPER_COLOURS, type Paper } from "@/lib/studio/pages";

import { type FilesApi, useBoardFiles } from "./useBoardFiles";

/**
 * One saved board, read-only.
 *
 * A module of its own so `BoardStill` can load it through `next/dynamic`:
 * Excalidraw and its stylesheet are about a megabyte, and a student's
 * homework list must not download that for a board nobody opens.
 *
 * View mode keeps pan and zoom, which a dense page of working needs on a
 * phone, and removes every tool that could change what was drawn.
 *
 * On its page's paper when that is known: white ink from a blackboard page is
 * invisible on white. With its pictures, an imported PDF page among them,
 * each fetched once from where the class stored it: a saved board holds only
 * their addresses.
 */
export default function BoardCanvas({
  elements,
  paper,
  sessionId,
}: {
  elements: readonly unknown[];
  paper?: Paper;
  /** The class it was saved in, whose pictures it shows. */
  sessionId: string;
}) {
  const [api, setApi] = useState<FilesApi | null>(null);
  const onApi = useCallback((instance: unknown) => setApi(instance as FilesApi), []);
  const { fetchMissing } = useBoardFiles({ api, sessionId });
  useEffect(() => fetchMissing(elements as readonly BoardElement[]), [fetchMissing, elements]);

  return (
    <Excalidraw
      excalidrawAPI={onApi}
      initialData={{
        elements: elements as never,
        ...(paper ? { appState: { viewBackgroundColor: PAPER_COLOURS[paper.colour] } } : {}),
        scrollToContent: true,
      }}
      gridModeEnabled={paper && paper.style === "graph"}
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
