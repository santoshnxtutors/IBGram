/**
 * Is this sign-in from a device the account has not used before?
 *
 * Pure. No Prisma, no `server-only`, no `next/headers` — the caller passes the
 * request's user-agent and the account's own `Session` rows. A decision that
 * ends in somebody's inbox should be provable without a database.
 *
 * ## Why a device is the platform and the browser, and not the IP address
 *
 * `Session` stores `userAgent` and `ipAddress`, and the address looks like the
 * sharper of the two. It is the opposite. A phone changes address between cell
 * towers and a home line changes it on every reconnect, so an identity built
 * on the address makes nearly every sign-in "new" — and an alert that fires on
 * every sign-in is one people learn to ignore, which costs more than the alert
 * was ever worth. Where the sign-in came from is still worth telling them, so
 * the address travels in the payload rather than in the identity.
 *
 * The whole user-agent string is wrong for the opposite reason: Chrome ships a
 * new major version every few weeks and raw equality would alert every user on
 * every browser update.
 *
 * So a device is the two facts the signed-in device list already shows a
 * person — their platform and their browser — and the alert therefore names
 * the same thing they are about to go and look at.
 *
 * The cost of that is real and worth stating: somebody signing in with your
 * password from the same platform and browser you use raises no alert. A
 * fingerprint fine enough to catch them would also fire on your own browser
 * updates and your own train journey, and nobody reads that alert either.
 */

/** As much of a `Session` row as the decision needs. */
export type DeviceSession = {
  id: string;
  userAgent: string | null;
  createdAt: Date;
};

export type NewDeviceSignIn = {
  /** The `Session` row this alert is about, so one sign-in alerts once. */
  sessionId: string;
  /** "Windows · Chrome" — the wording the device list uses. */
  device: string;
  signedInAt: Date;
};

/**
 * How recently the session must have been created for this to be a sign-in.
 *
 * The check runs on a server render, not at the moment the session row is
 * written, so without a window the first render after this code ships would
 * read every long-standing session as a brand new device and email the entire
 * user base at once. Fifteen minutes is long enough to survive a slow redirect
 * and a user who opens the dashboard in a second tab, and short enough that
 * the blast cannot happen.
 */
export const SIGN_IN_GRACE_MS = 15 * 60 * 1000;

/**
 * Ordered, because a user-agent names more than one of these.
 *
 * Edge says "Chrome" in its own string and Chrome on iOS says "Safari", so the
 * first match wins and the narrower claim is listed first. Reversing two lines
 * here would file every Edge sign-in as Chrome, which is a silent wrong answer
 * rather than a failure.
 */
const PLATFORMS: readonly (readonly [RegExp, string])[] = [
  [/iphone|ipad|ipod/i, "iPhone or iPad"],
  [/android/i, "Android"],
  [/mac os|macintosh/i, "Mac"],
  [/windows/i, "Windows"],
  [/cros|linux/i, "Linux"],
];

const BROWSERS: readonly (readonly [RegExp, string])[] = [
  // Edg/ on the desktop, EdgA/ on Android, EdgiOS/ on iOS, Edge/ on the old one.
  [/edg(e|a|ios)?\//i, "Edge"],
  [/opr\/|opera/i, "Opera"],
  [/chrome|crios|chromium/i, "Chrome"],
  [/firefox|fxios/i, "Firefox"],
  [/safari/i, "Safari"],
];

/**
 * A browser string, shortened to the two things a person recognises.
 *
 * Not a user-agent parser dependency: the question this answers is "was that
 * me, on my phone, last Tuesday", and the platform plus the browser answers
 * it. Deliberately the same two facts, in the same order, as the signed-in
 * device list — an alert that describes a device differently from the list the
 * person then opens is an alert they cannot act on.
 */
export function describeDevice(userAgent: string | null | undefined): string {
  const agent = userAgent?.trim();
  if (!agent) return "Unknown device";
  const platform = PLATFORMS.find(([pattern]) => pattern.test(agent))?.[1] ?? "Unknown device";
  const browser = BROWSERS.find(([pattern]) => pattern.test(agent))?.[1] ?? "a browser";
  return `${platform} · ${browser}`;
}

/**
 * The sign-in to alert about, or null for silence.
 *
 * Null on every uncertainty, and that asymmetry is deliberate: a missed alert
 * is a gap, a wrong one is a person told their account may be compromised when
 * it is not. The silent cases are
 *
 *   - no user-agent on the request: two devices we cannot tell apart are not
 *     evidence of a new one;
 *   - no session row matching this device: there is then nothing to key the
 *     alert on, so it could be re-sent on every render;
 *   - a second row for the same device: that is a previous sign-in from it, and
 *     previous sign-ins are the whole definition of a known device;
 *   - a row older than the grace window: a render on a session established
 *     long ago is not a sign-in.
 *
 * `sessions` is expected to carry revoked and expired rows too. A laptop signed
 * out last month is still a laptop this account has used, and dropping those
 * rows would alert somebody every time they came back to a device they own.
 */
export function newDeviceSignIn(input: {
  userAgent: string | null | undefined;
  sessions: readonly DeviceSession[];
  now: Date;
}): NewDeviceSignIn | null {
  if (!input.userAgent?.trim()) return null;
  const device = describeDevice(input.userAgent);

  const matching = input.sessions
    // A row with no user-agent is not evidence about any device, including an
    // unrecognisable one — otherwise one blank row would silence the alert for
    // every browser this parser cannot name.
    .filter((row) => Boolean(row.userAgent?.trim()) && describeDevice(row.userAgent) === device)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const current = matching[0];
  if (!current) return null;
  if (matching.length > 1) return null;
  if (input.now.getTime() - current.createdAt.getTime() > SIGN_IN_GRACE_MS) return null;

  return { sessionId: current.id, device, signedInAt: current.createdAt };
}
