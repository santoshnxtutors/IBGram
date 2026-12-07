"use client";

import { useEffect } from "react";

/**
 * Keyboard navigation for every Ledger on the page.
 *
 * Arrow up/down move between rows, Enter opens the focused row's link, Home/End
 * jump to the ends, and `/` focuses the nearest search field. Deliberately a
 * document-level listener rather than per-row handlers: the table is a server
 * component, so this is the only client code the Ledger ships.
 */
/**
 * Reference count: a page with two Ledgers renders two of these, and two
 * document listeners would make Enter push the route twice.
 */
/** Identifies the instance that actually owns the document listener. */
let ownerToken: symbol | null = null;

export function LedgerKeyboard() {
  useEffect(() => {
    // Ownership was asymmetric: any instance could decrement, but only the
    // first could detach. Unmounting table A therefore removed the listener
    // while table B was still mounted, killing keyboard nav for the page.
    if (ownerToken !== null) {
      return;
    }
    const token = Symbol("ledger-keyboard");
    ownerToken = token;

    function isTypingTarget(node: EventTarget | null): boolean {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable;
    }

    function rowsOf(table: HTMLElement): HTMLTableRowElement[] {
      return Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody > tr[tabindex]"));
    }

    function onKeyDown(event: KeyboardEvent) {
      // `/` focuses search from anywhere that is not already a field.
      if (event.key === "/" && !isTypingTarget(event.target) && !event.metaKey && !event.ctrlKey) {
        // A selector list matches in document order, so the earlier
        // alternatives were dead and `/` always focused the first search box on
        // the page. Prefer the one inside the ledger the user is actually in.
        const active = document.activeElement;
        const scope = active instanceof HTMLElement ? active.closest(".ac-ledger") : null;
        const search =
          scope?.querySelector<HTMLInputElement>('input[type="search"]') ??
          document.querySelector<HTMLInputElement>('.ac-ledger input[type="search"]') ??
          document.querySelector<HTMLInputElement>('input[type="search"]');
        if (search) {
          event.preventDefault();
          search.focus();
          search.select();
        }
        return;
      }

      if (isTypingTarget(event.target)) return;

      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return;

      const row = active.closest<HTMLTableRowElement>("tbody > tr[tabindex]");
      if (!row) return;

      const table = row.closest<HTMLElement>(".ac-ledger");
      if (!table) return;

      const rows = rowsOf(table);
      const index = rows.indexOf(row);
      if (index === -1) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        rows[Math.min(rows.length - 1, index + 1)]?.focus();
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        rows[Math.max(0, index - 1)]?.focus();
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        rows[0]?.focus();
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        rows[rows.length - 1]?.focus();
        return;
      }
      if (event.key === "Enter") {
        // Click the row's own <Link> rather than calling router.push: Next
        // intercepts the click, so prefetch and scroll behaviour match a real
        // click exactly, and this component needs no router — which keeps the
        // Ledger renderable in a plain test without a router provider.
        const link = row.querySelector<HTMLAnchorElement>("a[href]");
        if (link) {
          event.preventDefault();
          link.click();
        }
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (ownerToken === token) ownerToken = null;
    };
  }, []);

  return null;
}
