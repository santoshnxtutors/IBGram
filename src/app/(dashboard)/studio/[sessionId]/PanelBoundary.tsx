"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * One panel of the room, kept apart from the rest when it breaks.
 *
 * Without it an exception anywhere — the board, the graph, a past paper, the
 * chat — unmounted the whole classroom, and the LiveKit room's sound and
 * pictures went with it: a bug in one panel ended the lesson. The connection
 * lives in `Classroom.tsx`, outside every boundary, so only the broken panel
 * is swapped for a line and a button and the class carries on around it.
 *
 * A class, because React has no hook that catches. "Reload panel" draws the
 * panel afresh: React threw the broken tree away when the line replaced it,
 * so nothing of it survives to break again.
 */
export class PanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[studio] a panel stopped working:", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-center gap-3 rounded-[var(--ac-radius-sm)] border p-3 text-center text-[length:var(--ac-text-sm)]"
        style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)", color: "var(--ac-ink)" }}
      >
        <span>This panel stopped working.</span>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="min-h-11 rounded-[var(--ac-radius-sm)] px-4 font-semibold"
          style={{ background: "var(--ac-navy-500)", color: "#fff" }}
        >
          Reload panel
        </button>
      </div>
    );
  }
}
