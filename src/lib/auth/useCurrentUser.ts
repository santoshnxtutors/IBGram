"use client";

import { useCallback, useEffect, useState } from "react";
import type { CurrentUser } from "./types";

/**
 * One GET /api/auth/me per page load, shared by every caller: the header, the tutor directory
 * and the decision panel each used to send their own. A failed request is not kept, so the
 * next caller asks again. Signing in or out is a full page load, which starts this over.
 */
let shared: Promise<CurrentUser | null> | null = null;

/** The signed-in user, or null when signed out or unknown. Never rejects. */
export function fetchCurrentUser(): Promise<CurrentUser | null> {
  if (shared) return shared;
  const request: Promise<CurrentUser | null> = fetch("/api/auth/me/", { credentials: "include", cache: "no-store" })
    .then(async (res) => {
      if (res.status === 401) return null;
      const user = res.ok ? (await res.json())?.data?.user : null;
      if (!user?.id) throw new Error(`/api/auth/me answered ${res.status}`);
      return user as CurrentUser;
    })
    .catch(() => {
      if (shared === request) shared = null;
      return null;
    });
  shared = request;
  return request;
}

/**
 * Client hook for the logged-in user. Returns null when signed out.
 * `refresh` asks the backend again, after a change to the account (a name, a password).
 */
export function useCurrentUser() {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    void fetchCurrentUser().then((found) => {
      if (!active) return;
      setUser(found);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const refresh = useCallback(() => {
    shared = null;
    setReloadKey((key) => key + 1);
  }, []);

  return { user, loading, refresh };
}

/** Drops the shared answer, for when who `/api/auth/me` speaks for changes without a page load. */
export function forgetCurrentUser(): void {
  shared = null;
}

/** POST /api/auth/logout, then the caller should hard-navigate to reset state. */
export async function logoutCurrentUser(): Promise<void> {
  shared = null;
  try {
    await fetch("/api/auth/logout/", { method: "POST", credentials: "include" });
  } catch {
    // ignore network errors — still send the user to a signed-out view
  }
}
