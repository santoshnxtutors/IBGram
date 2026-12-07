"use client";

import { Printer } from "lucide-react";

import { studentButton } from "@/components/student";

/**
 * Save this invoice as a PDF.
 *
 * `window.print()` and a print stylesheet, not a PDF library — the same
 * reasoning the tutor statements are built on: the browser already has a
 * typeset-to-PDF engine, it honours the reader's own page size and language,
 * and it adds nothing to the bundle. The page IS the document, so what comes
 * out of the printer is what they were reading.
 *
 * Its own file rather than importing the tutor surface's `PrintButton`: that
 * one is 36px tall, and §4.6 is explicit that a 36px target with a 15px label
 * is a miss on the phone a parent actually opens this on. `studentButton` is
 * 44px for that reason. Importing it would also drag the tutor payout server
 * actions into this route's module graph for the sake of one `onClick`.
 */
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} {...studentButton("ghost")}>
      <Printer className="size-4" aria-hidden /> Save as PDF
    </button>
  );
}
