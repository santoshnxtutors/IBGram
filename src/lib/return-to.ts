type ReturnToKey = "tutor-compare" | "tutor-profile";

const RETURN_TO_STORAGE_KEYS: Record<ReturnToKey, string> = {
  "tutor-compare": "ibgram.returnTo.tutorCompare",
  "tutor-profile": "ibgram.returnTo.tutorProfile",
};

/**
 * The request header the `(dashboard)` layout reads the path and query from.
 *
 * A server layout is never handed the URL, so whatever runs ahead of it —
 * `src/proxy.ts` — has to put it here. Without the header the layout still
 * sends a signed-out visitor to sign in; they just land on their dashboard
 * afterwards instead of the page they asked for.
 */
export const PATHNAME_HEADER = "x-pathname";

/**
 * Where a signed-out visitor goes so that signing in brings them back.
 *
 * With the trailing slash, because `trailingSlash` is on and `/login?…` costs
 * a redirect hop. A path that would fail the guard below is dropped rather
 * than carried: the login page would refuse it anyway, and a returnTo the
 * page refuses is just noise on the URL.
 */
export function loginPath(returnTo: string | null | undefined): string {
  return returnTo && isInternalPath(returnTo) ? `/login/?returnTo=${encodeURIComponent(returnTo)}` : "/login/";
}

export function rememberReturnTo(key: ReturnToKey, returnTo: string, blockedPrefixes: string[] = []) {
  const safeReturnTo = getSafeReturnTo(returnTo, blockedPrefixes);
  if (!safeReturnTo || typeof window === "undefined") return;

  try {
    window.sessionStorage.setItem(RETURN_TO_STORAGE_KEYS[key], safeReturnTo);
  } catch {
    // Session storage can be unavailable in strict browser privacy modes.
  }
}

export function getStoredReturnTo(key: ReturnToKey, blockedPrefixes: string[] = []) {
  if (typeof window === "undefined") return undefined;

  try {
    return getSafeReturnTo(window.sessionStorage.getItem(RETURN_TO_STORAGE_KEYS[key]), blockedPrefixes);
  } catch {
    return undefined;
  }
}

export function getCurrentInternalPath() {
  if (typeof window === "undefined") return "/";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function storeLegacyReturnToFromUrl(key: ReturnToKey, blockedPrefixes: string[] = []) {
  if (typeof window === "undefined") return undefined;

  const url = new URL(window.location.href);
  const legacyReturnTo = getSafeReturnTo(url.searchParams.get("returnTo"), blockedPrefixes);
  if (!legacyReturnTo) return undefined;

  rememberReturnTo(key, legacyReturnTo, blockedPrefixes);
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${stripQueryParam(window.location.search, "returnTo")}${window.location.hash}`,
  );

  return legacyReturnTo;
}

/**
 * The one open-redirect guard. The login page, the signup page and the
 * sign-in form all send a visitor to whatever `?returnTo=` says, so all three
 * ask this — three copies of the check is how one of them ends up missing a
 * case.
 */
export function getSafeReturnTo(value: string | null | undefined, blockedPrefixes: string[] = []) {
  if (!value) return undefined;

  const returnTo = decodeReturnTo(value);
  if (!isInternalPath(returnTo)) return undefined;
  if (blockedPrefixes.some((prefix) => returnTo.startsWith(prefix))) return undefined;

  return returnTo;
}

/**
 * A path on this site, and nothing that a browser would read as another one.
 *
 * `//host` is the obvious escape. The two this used to let through are the
 * spellings browsers repair into it: a backslash is read as a slash, so
 * `/\evil.example` is `//evil.example`, and tabs and newlines are stripped
 * before the URL is parsed, so `/<tab>/evil.example` is too. Refused rather
 * than cleaned up — no link this app builds contains either.
 */
function isInternalPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  return ![...path].some((char) => char === "\\" || char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
}

function decodeReturnTo(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripQueryParam(search: string, name: string) {
  if (!search.startsWith("?")) return "";

  const filteredParts = search
    .slice(1)
    .split("&")
    .filter((part) => getQueryParamName(part) !== name);

  return filteredParts.length ? `?${filteredParts.join("&")}` : "";
}

function getQueryParamName(part: string) {
  const [rawName] = part.split("=", 1);

  try {
    return decodeURIComponent(rawName.replace(/\+/g, " "));
  } catch {
    return rawName;
  }
}
