import type { Prisma } from "@prisma/client";

import { assessProfile, type CompletenessVerdict } from "./profile-completeness";

const MODES = ["online", "home", "hybrid"] as const;

/**
 * The completeness verdict for a tutor AS STORED.
 *
 * The same `assessProfile` the editor's live track runs on the form, fed from
 * the tables instead — so the threshold the tutor watches is the one the
 * server enforces where a profile becomes public (the console's Publish, the
 * tutor's own "Go live again"). Until now it was only ever checked in the
 * browser, which is to say not checked.
 *
 * Takes the transaction it is asked inside, so the verdict is about the rows
 * that are about to commit, not the ones before them.
 */
export async function storedProfileVerdict(
  db: Prisma.TransactionClient,
  tutorId: string,
): Promise<CompletenessVerdict | null> {
  const tutor = await db.tutor.findUnique({
    where: { id: tutorId },
    select: {
      hourlyRate: true,
      experienceYears: true,
      bio: true,
      about: true,
      avatarUrl: true,
      profile: { select: { languages: true, education: true, metadata: true } },
      subjects: { select: { subjectName: true, level: true } },
      curriculums: { select: { curriculum: true } },
      locations: {
        where: { isActive: true },
        select: { onlineTutoringAvailable: true, homeTutoringAvailable: true, hybridTutoringAvailable: true },
      },
      _count: { select: { assets: true } },
    },
  });
  if (!tutor) return null;

  const metadata = tutor.profile?.metadata;
  const saved =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).teachingModes
      : undefined;
  const savedModes = Array.isArray(saved) ? saved.map((mode) => String(mode).toLowerCase()) : [];
  const bio = tutor.bio?.trim() ?? "";
  const about = tutor.about?.trim() ?? "";

  return assessProfile({
    // A level carried in an older name ("Mathematics AA HL") counts, as the
    // editor's track counts it — otherwise the track says "ready" and this refuses.
    subjects: tutor.subjects.map((row) => ({
      name: row.subjectName,
      level: row.level?.trim() || (/\b(HL|SL)\b/.exec(row.subjectName)?.[0] ?? null),
    })),
    curricula: [...new Set(tutor.curriculums.map((row) => row.curriculum))],
    locationCount: tutor.locations.length,
    modes: MODES.filter(
      (mode) =>
        savedModes.some((text) => text.includes(mode)) ||
        tutor.locations.some((row) => row[`${mode}TutoringAvailable` as const]),
    ),
    languages: tutor.profile?.languages ?? [],
    // Presence only, as the editor tests it: never parsed into a number.
    hourlyRate: tutor.hourlyRate === null ? null : tutor.hourlyRate.toString(),
    experienceYears: tutor.experienceYears,
    education: tutor.profile?.education ?? null,
    // The longer of the two the editor writes, as the editor's track reads it.
    intro: (about.length > bio.length ? about : bio) || null,
    // The profile photo is `avatarUrl` for a tutor who uploaded it themselves.
    assetCount: Math.max(tutor._count.assets, tutor.avatarUrl ? 1 : 0),
  });
}
