import "server-only";

import { revalidatePath, revalidateTag } from "next/cache";
import { perKeyLimit } from "@/lib/rate-limit";
import { getAffectedPathsForTutorProfile, TUTOR_LIST_TAGS, type RevalidationTargets } from "./affected-paths";
import { CACHE_TAGS } from "./cache-tags";

export const ADMIN_NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
} as const;

export function jsonNoStore(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  Object.entries(ADMIN_NO_STORE_HEADERS).forEach(([key, value]) => headers.set(key, value));
  return Response.json(data, { ...init, headers });
}

/** Set on a revalidation relayed from a sibling instance: applied there, never relayed again. */
export const FANOUT_HEADER = "x-ibgram-revalidate-fanout";

/** Site-wide tutor-list refreshes caused by tutors' own edits: at most one per this window. */
export const TUTOR_LIST_COALESCE_MS = 15 * 60_000;

type RevalidationState = {
  /** When the tutor-list tags were last refreshed, by anyone. */
  tutorListAt: number;
  /** A coalesced tutor-list refresh is waiting for the window to close. */
  tutorListQueued: boolean;
  selfEditLimited: (userId: string) => boolean;
};

declare global {
  var __ibgramRevalidation: RevalidationState | undefined;
}

// On globalThis so every route bundle in the process shares one window and one limit.
const state: RevalidationState = (globalThis.__ibgramRevalidation ??= {
  tutorListAt: 0,
  tutorListQueued: false,
  selfEditLimited: perKeyLimit(1, 60_000),
});

/**
 * Paths are refreshed now; tags stale-while-revalidate.
 *
 * Tags were revalidated with `{ expire: 0 }`, which makes Next treat every page
 * carrying the tag as missing: one tutor save turned ~9,100 cached pages into
 * blocking renders on the single Node process. "max" marks them stale instead,
 * so the next visitor gets the cached copy while the page re-renders behind it.
 * Paths are the few pages an edit is about, and stay immediate so the editor
 * sees the change on the next load.
 *
 * `expireNow` keeps `{ expire: 0 }` for a narrow tag whose old copy must not be
 * served even once, such as one tutor's reviews after a review is hidden. It
 * travels with the relay, so every instance drops its copy the same way.
 */
export function applyRevalidationTargets(
  targets: RevalidationTargets,
  { fanOut = true, expireNow = false }: { fanOut?: boolean; expireNow?: boolean } = {},
): RevalidationTargets {
  const paths = [...new Set(targets.paths)].filter(Boolean);
  const tags = [...new Set(targets.tags)].filter(Boolean);

  for (const tag of tags) {
    revalidateTag(tag, expireNow ? { expire: 0 } : "max");
  }

  for (const path of paths) {
    revalidatePath(path);
  }

  if (tags.includes(CACHE_TAGS.tutors)) state.tutorListAt = Date.now();

  const applied = { ...targets, paths, tags };
  if (fanOut) {
    const self = ownPort();
    for (const port of instancePorts()) {
      if (port !== self) void postRevalidation(port, applied, true, expireNow);
    }
  }
  return applied;
}

/**
 * A tutor changed their own public profile: a save, a photo, a visibility flip.
 * Callers only get here for a profile that is (or just stopped being) public.
 *
 * Their own pages refresh at once, at most once a minute per account. The
 * ~9,000 pages that list tutors refresh at most once per TUTOR_LIST_COALESCE_MS
 * for all tutors together, because sign-up is open and any tutor account could
 * otherwise loop these routes and keep the whole site re-rendering. A refresh
 * that falls inside the window is sent when it closes, and the tutor's own
 * pages carry the same tags, so an edit past the per-account limit still shows
 * by then.
 */
export function revalidateTutorSelfEdit(userId: string, tutor: { id: string; slug: string }): void {
  if (!state.selfEditLimited(userId)) {
    applyRevalidationTargets(getAffectedPathsForTutorProfile(tutor));
  }

  const wait = state.tutorListAt + TUTOR_LIST_COALESCE_MS - Date.now();
  if (wait <= 0) {
    applyRevalidationTargets({ paths: [], tags: [...TUTOR_LIST_TAGS], reason: "tutor edited own profile" });
    return;
  }
  // ponytail: without REVALIDATION_SECRET the deferred send cannot authenticate, so it waits
  // for the next edit after the window (or the data's own revalidate window).
  if (state.tutorListQueued || !process.env.REVALIDATION_SECRET?.trim()) return;
  state.tutorListQueued = true;
  const queuedAt = Date.now();
  // Outside a request revalidateTag has no cache to write to, so the deferred refresh is a
  // request to this instance's own /api/revalidate/, which then relays it to the siblings.
  setTimeout(() => {
    state.tutorListQueued = false;
    // Refreshed since this edit was queued (an edit by the team, or a sibling's relay).
    if (state.tutorListAt > queuedAt) return;
    void postRevalidation(ownPort(), { paths: [], tags: [...TUTOR_LIST_TAGS], reason: "tutor edits, coalesced" }, false);
  }, wait);
}

function ownPort(): string {
  return process.env.PORT?.trim() || "3000";
}

/**
 * Every Next instance's port, from NEXT_INSTANCE_PORTS (set by ecosystem.config.js).
 * Next keeps revalidated tags in process memory, so a revalidation reaches only
 * the instance that ran it unless it is relayed.
 */
function instancePorts(): string[] {
  return (process.env.NEXT_INSTANCE_PORTS ?? "")
    .split(",")
    .map((port) => port.trim())
    .filter((port) => /^\d+$/.test(port));
}

async function postRevalidation(
  port: string,
  targets: RevalidationTargets,
  relayed: boolean,
  expireNow = false,
): Promise<void> {
  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret || (!targets.paths.length && !targets.tags.length)) return;
  try {
    await fetch(`http://127.0.0.1:${port}/api/revalidate/`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-revalidation-secret": secret,
        ...(relayed ? { [FANOUT_HEADER]: "1" } : {}),
      },
      body: JSON.stringify({
        paths: targets.paths,
        tags: targets.tags,
        reason: targets.reason,
        ...(expireNow ? { expireNow: true } : {}),
      }),
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // Best effort: an instance that missed it serves its copy until that page's own window lapses.
  }
}
