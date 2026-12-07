import { describe, expect, it } from "vitest";

import { acceptInvite, inviteState, type ParentInvite } from "@/lib/student/family";

/**
 * `inviteState` is the one ordering of what a stored invite means, and it has
 * two callers that must never disagree: the account panel, which decides
 * whether to offer "Withdraw", and `/family/accept/[token]`, which decides
 * whether to spend the link. Before it existed the precedence was written once
 * in `acceptInvite` and would have been written a second time in the loader —
 * and the way that disagreement shows up in production is a panel offering to
 * withdraw a link somebody has already used.
 *
 * So these tests do two jobs: they pin the order, and they check that
 * `acceptInvite` still refuses with the error that matches the state.
 */

const NOW = Date.UTC(2026, 2, 15, 9, 30); // 2026-03-15T09:30Z
const DAY = 24 * 60 * 60_000;

function invite(over: Partial<ParentInvite> = {}): ParentInvite {
  return {
    token: "tok_abc",
    familyId: "fam_A",
    studentId: "stu_1",
    invitedByUserId: "stu_1",
    channel: "email",
    to: "dad@example.com",
    permissions: { chat: true },
    createdAt: NOW - DAY,
    expiresAt: NOW + 6 * DAY,
    acceptedAt: null,
    revokedAt: null,
    ...over,
  };
}

/** The parent the invite was actually sent to, so a refusal in these tests is
 *  always about the invite's STATE and never about who is holding it. */
const acceptor = { userId: "par_1", email: "dad@example.com" };

describe("inviteState", () => {
  it("calls a live, unused invite pending", () => {
    expect(inviteState(invite(), NOW)).toBe("pending");
  });

  it("is dead exactly at expiresAt, and alive one millisecond before", () => {
    // The deadline is the first moment the link is dead, not the last moment it
    // works. A passwordless credential rounds against itself, and the
    // off-by-one that matters here is the one that leaves it valid.
    expect(inviteState(invite({ expiresAt: NOW }), NOW)).toBe("expired");
    expect(inviteState(invite({ expiresAt: NOW + 1 }), NOW)).toBe("pending");
  });

  it("says accepted rather than expired for a used link that has also gone stale", () => {
    // The likeliest reader of this state is the parent who already accepted,
    // and "expired" would send them to ask for another link instead of simply
    // signing in. That is the whole reason the order is chosen rather than
    // incidental.
    const used = invite({ acceptedAt: NOW - 2 * DAY, expiresAt: NOW - DAY });
    expect(inviteState(used, NOW)).toBe("accepted");
  });

  it("says revoked rather than expired when the student withdrew it", () => {
    // "Expired" invites a resend of something the student deliberately took
    // back, which is the opposite of what they asked for.
    const revoked = invite({ revokedAt: NOW - 2 * DAY, expiresAt: NOW - DAY });
    expect(inviteState(revoked, NOW)).toBe("revoked");
  });

  it("prefers accepted over revoked when a used invite was revoked afterwards", () => {
    // Both columns filled is a real row: a student withdraws a link without
    // realising it has already been opened. The access exists either way, so
    // the state has to be the one that explains the membership now on screen.
    const both = invite({ acceptedAt: NOW - 2 * DAY, revokedAt: NOW - DAY });
    expect(inviteState(both, NOW)).toBe("accepted");
  });

  it("reports an undateable invite as unreadable rather than live", () => {
    // `toEpoch` returns null and not NaN for exactly this case: every
    // comparison against NaN is false, so a NaN deadline would have read as
    // "not expired" — a credential failing in the direction that grants
    // access. Unknown is not pending.
    expect(inviteState(invite({ expiresAt: Number.NaN }), NOW)).toBe("unreadable");
    expect(inviteState(invite(), "not a date")).toBe("unreadable");
  });

  it("still answers accepted when the deadline is unreadable", () => {
    // The row was used. A corrupt date cannot un-use it, and answering
    // "unreadable" here would hide a live membership behind a data problem.
    expect(inviteState(invite({ expiresAt: Number.NaN, acceptedAt: NOW - DAY }), NOW)).toBe("accepted");
  });
});

describe("acceptInvite agrees with inviteState", () => {
  /** Each state, and the refusal a parent must read for it. `pending` is the
   *  only one that lets the link be spent. */
  const cases = [
    { state: "accepted", row: invite({ acceptedAt: NOW - DAY }), error: "already-used" },
    { state: "revoked", row: invite({ revokedAt: NOW - DAY }), error: "revoked" },
    { state: "expired", row: invite({ expiresAt: NOW }), error: "expired" },
  ] as const;

  for (const probe of cases) {
    it(`refuses a ${probe.state} invite with ${probe.error}`, () => {
      expect(inviteState(probe.row, NOW)).toBe(probe.state);
      const result = acceptInvite(probe.row, acceptor, NOW);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toBe(probe.error);
    });
  }

  it("spends a pending invite", () => {
    expect(inviteState(invite(), NOW)).toBe("pending");
    expect(acceptInvite(invite(), acceptor, NOW).ok).toBe(true);
  });

  it("still calls an undateable invite bad-invite, not unreadable", () => {
    // The validation block runs before the state is asked, so an invite with no
    // readable deadline is refused as damaged. Worth pinning: moving the state
    // check above that block would change the sentence a parent reads from
    // "this link is damaged" to nothing the error map has a case for.
    const result = acceptInvite(invite({ expiresAt: Number.NaN }), acceptor, NOW);
    expect(!result.ok && result.error).toBe("bad-invite");
  });
});
