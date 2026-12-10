import "server-only";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { pickPrimaryLocation } from "@/lib/tutors/admin-tutor-location-fields";

/**
 * The three things the tutor editor could not do, loaded in one place.
 *
 * The editor's own form (`_components/AdminForms.tsx`) posts a flat payload of
 * profile text. These are the parts that are not text: the login a tutor signs
 * in with, which of their locations is their city, and the rate every price on
 * the public site is derived from.
 *
 * Money leaves Prisma as a `Decimal` and is turned into a string HERE, once.
 * `Number()` on a rate is how a rupee figure becomes 999.9899999999999 three
 * calls later, and the pricing contract in `src/lib/booking/plans.ts` takes a
 * string.
 */

export type TutorLoginState = {
  /** Null when this tutor cannot sign in at all. */
  userId: string | null;
  /** The address the login uses. Not necessarily `Tutor.email`. */
  loginEmail: string | null;
  username: string | null;
  accountStatus: string | null;
  lastLoginAt: Date | null;
  /** The contact email on the public profile. */
  profileEmail: string | null;
  profilePhone: string | null;
};

export type TutorLocationChoice = {
  id: string;
  place: string;
  cityName: string;
  isPrimary: boolean;
  isActive: boolean;
};

export type TutorFeeState = {
  /** The exact decimal as a string, or null when no rate is set. */
  hourlyRate: string | null;
  currency: string;
};

export type TutorEditorExtras = {
  tutorId: string;
  slug: string;
  name: string;
  login: TutorLoginState;
  /** Null for a viewer without `money.rates`: the rate is not even read for them. */
  fees: TutorFeeState | null;
  locations: TutorLocationChoice[];
  /** False when this database has no `isPrimary` column yet. */
  locationsReady: boolean;
};

/**
 * True for "this table or column does not exist", and nothing else.
 *
 * Matched on the code, never the message, which is localised and not a
 * contract. Anything else — a connection failure, a constraint, a timeout —
 * keeps throwing: silently rendering "no locations" for a database that is
 * merely down would have an operator retype a city that is already there.
 */
function isMissingSchema(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2021" || error.code === "P2022") return true;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "42703";
}

function placeLabel(row: {
  cityName: string;
  areaName: string | null;
  sectorName: string | null;
  societyName: string | null;
}): string {
  const parts = [row.societyName, row.sectorName, row.areaName, row.cityName].filter(Boolean);
  return parts.join(", ") || row.cityName;
}

export async function loadTutorEditorExtras(
  idOrSlug: string,
  { rates = false }: { rates?: boolean } = {},
): Promise<TutorEditorExtras | null> {
  const tutor = await prisma.tutor.findFirst({
    where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
    select: {
      id: true,
      slug: true,
      displayName: true,
      email: true,
      phone: true,
      userId: true,
      hourlyRate: rates,
      currency: rates,
      owner: { select: { email: true, username: true, status: true, lastLoginAt: true } },
    },
  });
  if (!tutor) return null;

  let locations: TutorLocationChoice[] = [];
  let locationsReady = true;
  try {
    const rows = await prisma.tutorLocation.findMany({
      where: { tutorId: tutor.id },
      select: {
        id: true,
        cityName: true,
        areaName: true,
        sectorName: true,
        societyName: true,
        isPrimary: true,
        isActive: true,
        priority: true,
      },
    });
    // The flag is the answer when it is set; the deterministic pick is the
    // answer when it is not, so the editor shows the same city the public
    // profile does instead of an empty radio group.
    const effective = pickPrimaryLocation(rows);
    locations = rows.map((row) => ({
      id: row.id,
      place: placeLabel(row),
      cityName: row.cityName,
      isPrimary: row.isPrimary || (!rows.some((other) => other.isPrimary) && row.id === effective?.id),
      isActive: row.isActive,
    }));
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    locationsReady = false;
  }

  return {
    tutorId: tutor.id,
    slug: tutor.slug,
    name: tutor.displayName,
    login: {
      userId: tutor.userId,
      loginEmail: tutor.owner?.email ?? null,
      username: tutor.owner?.username ?? null,
      accountStatus: tutor.owner?.status ?? null,
      lastLoginAt: tutor.owner?.lastLoginAt ?? null,
      profileEmail: tutor.email,
      profilePhone: tutor.phone,
    },
    fees: rates
      ? {
          // Decimal -> string once, at the loader. Never Number().
          hourlyRate: tutor.hourlyRate == null ? null : tutor.hourlyRate.toString(),
          currency: tutor.currency || "INR",
        }
      : null,
    locations,
    locationsReady,
  };
}
