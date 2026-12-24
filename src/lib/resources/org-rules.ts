/**
 * Who may buy which multi-login plan, and the checks behind a school's proof.
 *
 *  - Study group: anyone signed in. No proof (students), but the buyer's own
 *    login is one of the seats, so a "group of 4" is 4 people, not 5.
 *  - Tutor: an IBGram tutor account, or an approved school. Without this, three
 *    friends would pick "Tutor" for the bigger discount.
 *  - School or institute: only after staff approve the organisation's proof:
 *    a code sent to an official (not free-mail) address AND a document.
 *  - Family: anyone signed in (a parent). It is sold only on the Family Pass,
 *    for exactly two children; the parent holds no seat of their own.
 *
 * Pure: the buy card, checkout, the apply page and admin all read it.
 */

import type { PlanKey } from "./license-plans";

export type OrgStatus = "draft" | "pending" | "approved" | "rejected" | "suspended";
export type OrgKind = "school" | "institute";

/** Addresses anyone can open in a minute. A school's official email is never one of these. */
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "yahoo.co.uk", "ymail.com", "rocketmail.com",
  "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "live.in", "msn.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "mail.com", "zohomail.com", "zohomail.in",
  "yandex.com", "yandex.ru", "rediffmail.com", "qq.com", "163.com", "126.com", "tutanota.com", "tuta.io", "hey.com",
  "fastmail.com", "inbox.com", "mail.ru", "web.de", "libero.it", "naver.com", "daum.net",
]);

/** Throwaway inboxes: refused everywhere a school gives an address. */
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "temp-mail.org", "tempmail.com", "yopmail.com",
  "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com", "maildrop.cc", "throwawaymail.com",
]);

export function emailDomain(email: string): string | null {
  const m = /^[^\s@]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(email.trim());
  return m ? m[1].toLowerCase() : null;
}

export function siteDomain(website: string | null | undefined): string | null {
  if (!website?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return /\.[a-z]{2,}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export const isFreeMail = (email: string) => {
  const d = emailDomain(email);
  return !!d && FREE_MAIL.has(d);
};
export const isDisposable = (email: string) => {
  const d = emailDomain(email);
  return !!d && (DISPOSABLE.has(d) || [...DISPOSABLE].some((x) => d.endsWith(`.${x}`)));
};

/** The email is at the website's domain or a sub-domain of it (staff.school.edu.in at school.edu.in), either way round. */
export function domainMatches(email: string, website: string | null | undefined): boolean {
  const e = emailDomain(email);
  const s = siteDomain(website);
  if (!e || !s || FREE_MAIL.has(e)) return false;
  return e === s || e.endsWith(`.${s}`) || s.endsWith(`.${e}`);
}

export type OrgInput = {
  kind: string;
  name: string;
  country: string;
  city: string;
  website?: string | null;
  officialEmail: string;
  role: string;
  students?: number | null;
};

export function orgInputErrors(input: OrgInput): string[] {
  const errors: string[] = [];
  if (input.kind !== "school" && input.kind !== "institute") errors.push("Choose school or institute.");
  if (input.name.trim().length < 3 || input.name.length > 160) errors.push("Give the organisation's full name.");
  if (input.country.trim().length < 2 || input.country.length > 60) errors.push("Give the country.");
  if (input.city.trim().length < 2 || input.city.length > 80) errors.push("Give the city.");
  if (input.role.trim().length < 2 || input.role.length > 80) errors.push("Give your role, for example Head of Maths.");
  if (input.website?.trim() && !siteDomain(input.website)) errors.push("That website address does not look right.");
  if (!emailDomain(input.officialEmail)) errors.push("Give a valid official email address.");
  else if (isFreeMail(input.officialEmail) || isDisposable(input.officialEmail)) {
    errors.push("Use the organisation's own email address, not a personal one (Gmail, Outlook, Yahoo and similar are not accepted).");
  }
  if (input.students != null && !(Number.isInteger(input.students) && input.students >= 1 && input.students <= 100_000)) {
    errors.push("Number of students should be a whole number.");
  }
  return errors;
}

export type Buyer = { accountType: string | null; org: { status: OrgStatus } | null };
export type PlanGate = { ok: true } | { ok: false; error: string; apply?: true };

export function planGate(buyer: Buyer, plan: PlanKey): PlanGate {
  const org = buyer.org?.status ?? null;
  if (plan === "group" || plan === "family") return { ok: true };
  if (org === "suspended") return { ok: false, error: "Team plans are paused on this account. Contact us." };
  if (plan === "tutor") {
    if (buyer.accountType === "tutor" || org === "approved") return { ok: true };
    return {
      ok: false,
      error: "The Tutor plan is for IBGram tutor accounts. Students studying together can choose Study group; a school or institute can apply for the School plan.",
    };
  }
  if (org === "approved") return { ok: true };
  if (org === "pending") return { ok: false, error: "We are checking your organisation's proof, usually within one working day. You can buy as soon as it is approved." };
  return {
    ok: false,
    apply: true,
    error:
      org === "rejected"
        ? "Your organisation's application was not approved. Open it to see why and send it again."
        : "The School plan needs a quick check that you are a school or institute. Apply once; it usually takes one working day.",
  };
}

/** Seats the owner may hand out. In a study group the buyer is one of the learners; a tutor or school buys for others. */
export const invitable = (plan: string, seats: number) => (plan === "group" ? Math.max(0, seats - 1) : seats);

/** The proof file's real type from its first bytes; the name and the browser's claim are not trusted. */
export function sniffProof(bytes: Uint8Array): "pdf" | "png" | "jpg" | null {
  const b = bytes;
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return "pdf";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  return null;
}

export const PROOF_MAX_BYTES = 5 * 1024 * 1024;
