// Tutors stored under Gurugram (the old default) who are not from there. A city is only changed when
// the tutor's own application, or their own profile text, names another one.
//   npx tsx --env-file=.env scripts/new-tutors/fix-locations-dec.ts          # dry run
//   npx tsx --env-file=.env scripts/new-tutors/fix-locations-dec.ts --write
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const WRITE = process.argv.includes("--write");
const slugify = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Place = { country: [string, string]; state: string; city: string; tz: string };
const IN = (state: string, city: string): Place => ({ country: ["India", "IN"], state, city, tz: "Asia/Kolkata" });
const DELHI = IN("Delhi", "Delhi");
const GURUGRAM = IN("Haryana", "Gurugram");

const MOVES: { slug: string; why: string; to: Place; also?: Place[] }[] = [
  { slug: "amit-badola-ib-igcse-a-level-physics-tutor", why: "application", to: IN("Uttarakhand", "Dehradun") },
  { slug: "lina-maria-moya-ib-french-spanish-tutor", why: "application", to: { country: ["Colombia", "CO"], state: "Bogotá", city: "Bogotá", tz: "America/Bogota" } },
  { slug: "mateus-berutto-figueiredo-ib-igcse-global-politics-economics-tutor", why: "application", to: { country: ["Brazil", "BR"], state: "Rio de Janeiro", city: "Rio de Janeiro", tz: "America/Sao_Paulo" } },
  { slug: "meghna-thakkar-ib-igcse-a-level-biology-tutor", why: "application", to: IN("Maharashtra", "Mumbai") },
  { slug: "nada-radwan-ib-dp-myp-chemistry-tutor", why: "application", to: { country: ["Egypt", "EG"], state: "Alexandria", city: "Alexandria", tz: "Africa/Cairo" } },
  { slug: "anindya-tiwari", why: "application", to: IN("Uttar Pradesh", "Noida") },
  { slug: "suman-sharma-ib-igcse-pyp-online-tutor", why: "profile: based in New Delhi", to: DELHI },
  { slug: "mumtaj-ib-dp-igcse-economics-business-studies-tutor", why: "profile: teaches full-time at a school in Chennai", to: IN("Tamil Nadu", "Chennai") },
  { slug: "arvind-agnihotri-ib-business-management-igcse-tutor", why: "profile: currently teaches at a school in Surat", to: IN("Gujarat", "Surat") },
  { slug: "lucky-dave-ib-myp-dp-english-language-literature-tutor", why: "profile: currently heads a section at a school in Ahmedabad", to: IN("Gujarat", "Ahmedabad") },
  // Typed at sign-up as one city, "Gurugram, Faridabad, Delhi".
  { slug: "ashish-sharma", why: "three cities typed as one", to: GURUGRAM, also: [IN("Haryana", "Faridabad"), DELHI] },
  // Typed as "RAK" under the emirate of Dubai.
  { slug: "farzana-asghar", why: "RAK spelled out", to: { country: ["United Arab Emirates", "AE"], state: "Ras Al Khaimah", city: "Ras Al Khaimah", tz: "Asia/Dubai" } },
];
// Right city, badly typed. The slug stays.
const RENAMES = [{ slug: "amritsar", name: "Amritsar" }, { slug: "helsingborg", name: "Helsingborg", state: "Skåne" }];

async function ensureCity(p: Place) {
  const [cName, code] = p.country;
  let country = await prisma.country.findUnique({ where: { code } });
  country ??= await prisma.country.create({ data: { name: cName, code, slug: slugify(cName) } });
  // By state too: there is a stray second "Gurugram" whose state is "India".
  const city = await prisma.city.findFirst({ where: { countryId: country.id, slug: slugify(p.city), state: { name: p.state } } });
  if (city) return city;
  let state = await prisma.state.findFirst({ where: { countryId: country.id, name: p.state } });
  state ??= await prisma.state.create({ data: { countryId: country.id, name: p.state, slug: slugify(p.state) } });
  return prisma.city.create({ data: { countryId: country.id, stateId: state.id, name: p.city, slug: slugify(p.city), timezone: p.tz } });
}

(async () => {
  console.log(WRITE ? "WRITING" : "DRY RUN");
  const tutors = await prisma.tutor.findMany({ where: { slug: { in: MOVES.map((m) => m.slug) }, deletedAt: null }, include: { locations: true, profile: { select: { tags: true } } } });
  const typed = await prisma.city.findMany({ where: { slug: { in: RENAMES.map((r) => r.slug) } }, include: { state: true } });
  for (const m of MOVES) {
    const t = tutors.find((x) => x.slug === m.slug);
    if (!t || t.locations.length !== 1) throw new Error(`${m.slug}: expected one location, found ${t?.locations.length}`);
    const l = t.locations[0]!;
    const gur = /gurgaon|gurugram/i.test([t.headline, t.bio, t.about, t.profile?.tags.join(" "), JSON.stringify(t.faqs)].join(" "));
    console.log(`${t.displayName}: ${l.cityName} (${l.areaName ?? "no area"}) -> ${[m.to, ...(m.also ?? [])].map((p) => p.city).join(" + ")}, ${m.to.country[0]} | ${m.why}${gur ? " | TEXT MENTIONS GURGAON" : ""}`);
  }
  console.log(`renames: ${typed.map((c) => c.name).join(", ")}`);
  if (!WRITE) return prisma.$disconnect();

  mkdirSync("tmp", { recursive: true });
  writeFileSync("tmp/fix-locations-dec-backup.json", JSON.stringify({ at: new Date().toISOString(), tutors, typed }, null, 1)); // git-ignored

  for (const m of MOVES) {
    const t = tutors.find((x) => x.slug === m.slug)!;
    const l = t.locations[0]!;
    const city = await ensureCity(m.to);
    const also = await Promise.all((m.also ?? []).map(ensureCity));
    // An area the tutor already had for the real city ("All over Dehradun", "Smouha") is right; the Gurgaon or Delhi one is not.
    const keep = l.areaName && !/gurgaon|gurugram|delhi/i.test(l.areaName);
    const areaOf = (name: string) => ({ areaName: `All over ${name}`, areaSlug: slugify(`All over ${name}`) });
    await prisma.$transaction([
      prisma.tutorLocation.update({ where: { id: l.id }, data: { cityId: city.id, cityName: city.name, citySlug: city.slug, isPrimary: true, areaId: null, sectorId: null, societyId: null, schoolId: null, ...(keep ? {} : areaOf(city.name)) } }),
      ...also.map((c) => prisma.tutorLocation.create({
        data: { tutorId: t.id, cityId: c.id, cityName: c.name, citySlug: c.slug, ...areaOf(c.name), isPrimary: false, homeTutoringAvailable: l.homeTutoringAvailable, onlineTutoringAvailable: l.onlineTutoringAvailable, hybridTutoringAvailable: l.hybridTutoringAvailable, notes: l.notes },
      })),
    ]);
  }
  for (const r of RENAMES) {
    const c = typed.find((x) => x.slug === r.slug);
    if (!c) continue;
    await prisma.city.update({ where: { id: c.id }, data: { name: r.name } });
    if (r.state) await prisma.state.update({ where: { id: c.stateId }, data: { name: r.state } });
    await prisma.tutorLocation.updateMany({ where: { cityId: c.id }, data: { cityName: r.name } });
  }
  for (const t of await prisma.tutor.findMany({ where: { slug: { in: MOVES.map((m) => m.slug) } }, select: { displayName: true, locations: { select: { cityName: true, areaName: true, city: { select: { state: { select: { name: true } }, country: { select: { name: true } } } } } } } })) {
    console.log(`ok   ${t.displayName}: ${t.locations.map((l) => `${l.cityName}, ${l.city.state.name}, ${l.city.country.name} (${l.areaName})`).join(" | ")}`);
  }
  const changed = await prisma.tutor.findMany({ where: { OR: [{ slug: { in: MOVES.map((m) => m.slug) } }, { locations: { some: { citySlug: { in: RENAMES.map((r) => r.slug) } } } }] }, select: { slug: true } });
  await prisma.$disconnect();

  const secret = process.env.REVALIDATION_SECRET?.trim();
  if (!secret) return console.log("REVALIDATION_SECRET not set: the site stays stale for up to 6 hours.");
  const res = await fetch("https://www.ibgram.com/api/revalidate/", {
    method: "POST", headers: { "content-type": "application/json", "x-revalidation-secret": secret },
    body: JSON.stringify({ tags: ["cms:tutors", "cms:tutor-visibility"], paths: ["/tutors/", ...changed.map((t) => `/tutor-profile/${t.slug}/`)], expireNow: true, reason: "scripts/new-tutors/fix-locations-dec.ts" }),
  });
  console.log(`site cache refresh: ${res.status}`);
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await prisma.$disconnect(); process.exit(1); });
