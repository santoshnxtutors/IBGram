"use client";

/**
 * What the browser may load while staff are viewing a dashboard as somebody.
 *
 * The view-as ticket is never sent to `/api` (see `ticketCookiePaths`), so every
 * request the browser makes there is answered as the STAFF member: their chat,
 * their profile, and their account on a save. So, while viewing, no `/api`
 * request leaves the browser. `/api/auth/me` is answered with the person being
 * viewed, as the server layout already resolved and logged it; everything else
 * is refused here, and the panels built on it say they are not shown.
 *
 * This never widens a read: the server still answers `/api` exactly as before.
 */

import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

import type { CurrentUser } from "@/lib/auth/types";
import { forgetCurrentUser } from "@/lib/auth/useCurrentUser";

export const VIEWING_AS_REFUSAL = "Not available while viewing as another user. Nothing was read or changed.";

const Viewing = createContext(false);

export const useViewingAs = () => useContext(Viewing);

export function viewAsFetch(real: typeof fetch, user: CurrentUser): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return real(input, init);

    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.pathname.replace(/\/$/, "") === "/api/auth/me") {
      return Response.json({ success: true, data: { user } });
    }
    return Response.json({ success: false, error: VIEWING_AS_REFUSAL }, { status: 403 });
  };
}

/** `user` is the person being viewed, or null for an ordinary request. */
export function ViewingAsProvider({ user, children }: { user: CurrentUser | null; children: ReactNode }) {
  // A layout effect: all of them run before any child's `useEffect` sends a request.
  useLayoutEffect(() => {
    if (!user) return;
    const real = window.fetch;
    window.fetch = viewAsFetch(real.bind(window), user);
    forgetCurrentUser();
    return () => {
      window.fetch = real;
      forgetCurrentUser();
    };
  }, [user]);

  return <Viewing.Provider value={user !== null}>{children}</Viewing.Provider>;
}

export function NotShownNotice({ what }: { what: string }) {
  return (
    <p
      className="rounded-[var(--ac-radius)] border px-4 py-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
    >
      <strong>{what}: not shown while viewing as another user.</strong>
    </p>
  );
}

/** A panel the browser loads from `/api`: replaced, and never mounted, while viewing as. */
export function NotWhileViewing({ what, children }: { what: string; children: ReactNode }) {
  return useViewingAs() ? <NotShownNotice what={what} /> : children;
}
