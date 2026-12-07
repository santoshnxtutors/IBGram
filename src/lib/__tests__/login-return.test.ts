import { describe, expect, it } from "vitest";

import { getSafeReturnTo, loginPath } from "@/lib/return-to";

/**
 * Signing in resumes the page that asked for it.
 *
 * The dashboard gate used to send everyone to a bare `/login`, so a class
 * link opened from an email while signed out landed on Home after sign-in —
 * the machinery to come back existed and nothing fed it. `loginPath` is what
 * the gate now builds, and `getSafeReturnTo` is the single guard the login
 * page, the signup page and the sign-in form all read it back through; a
 * hole in it is an open redirect on the sign-in page, which is the page a
 * phishing link most wants to borrow.
 */

describe("loginPath — where the dashboard gate sends a signed-out visitor", () => {
  it("carries the page and its query, encoded once, to the slashed login URL", () => {
    // `?child=` is the whole point of the deep link a parent was sent, and
    // `trailingSlash` is on, so `/login?…` would cost a redirect hop.
    expect(loginPath("/student/payments/?child=stu_1")).toBe(
      "/login/?returnTo=%2Fstudent%2Fpayments%2F%3Fchild%3Dstu_1",
    );
  });

  it("round-trips through the guard the login page reads it back with", () => {
    const returnTo = new URL(loginPath("/student/schedule/?rate=ts_9"), "https://ibgram.example").searchParams.get(
      "returnTo",
    );

    expect(getSafeReturnTo(returnTo)).toBe("/student/schedule/?rate=ts_9");
  });

  it("still sends the visitor to sign in when there is no usable path", () => {
    // No header means the proxy did not run for this route. The gate must
    // still close; it just cannot promise the way back.
    expect(loginPath(null)).toBe("/login/");
    expect(loginPath("")).toBe("/login/");
    expect(loginPath("https://evil.example/")).toBe("/login/");
  });
});

describe("getSafeReturnTo — the spellings browsers turn into another site", () => {
  it("refuses a backslash, which a browser reads as a slash", () => {
    // `/\evil.example` is `//evil.example` to the URL parser: a
    // protocol-relative link off the site, past a check for `//` alone.
    expect(getSafeReturnTo("/\\evil.example")).toBeUndefined();
    expect(getSafeReturnTo("/%5Cevil.example")).toBeUndefined();
  });

  it("refuses tabs and newlines, which a browser strips before parsing", () => {
    expect(getSafeReturnTo("/\t/evil.example")).toBeUndefined();
    expect(getSafeReturnTo("/%0A/evil.example")).toBeUndefined();
  });

  it("still accepts an ordinary dashboard path with its query", () => {
    expect(getSafeReturnTo("/student/payments/?child=stu_1")).toBe("/student/payments/?child=stu_1");
  });
});
