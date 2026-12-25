/**
 * scripts/hiring-seo/build-matrix.ts
 *
 * Generates:
 *   src/lib/hiring-seo/pages-data.json   — the full page matrix (meta only, no content)
 *   src/lib/hiring-seo/registry.json     — open/paused status per leaf
 *
 * Run: npx tsx scripts/hiring-seo/build-matrix.ts
 */

import { readFileSync, writeFileSync } from "fs";
import { resolve } from "path";

const ROOT = resolve(__dirname, "../..");
const LIB = resolve(ROOT, "src/lib/hiring-seo");

interface Country { slug: string; name: string; code: string; tier: string; hreflang: string; ogLocale: string; leaves: number; utcOffset: number; currency: string; currencySymbol: string; taxStatus: string; safeguardingCheck: string; nationalCurriculum: string; googleJobs: boolean; ibSchools: number; region: string; }
interface Role { slug: string; name: string; programme: string; }

const countries: Country[] = JSON.parse(readFileSync(resolve(__dirname, "data/countries.json"), "utf8"));
const roles: Role[] = JSON.parse(readFileSync(resolve(__dirname, "data/roles.json"), "utf8"));

// Language placement: which countries get which language roles
const LANGUAGE_PLACEMENT: Record<string, string[]> = {
  "ib-french": ["uk","france","belgium","switzerland","canada","morocco","tunisia","senegal","ivory-coast","luxembourg","cameroon"],
  "ib-spanish": ["uk","spain","usa","mexico","argentina","colombia","chile","peru","ecuador","costa-rica","panama","uruguay"],
  "ib-german": ["germany","austria","switzerland","luxembourg"],
  "ib-mandarin": ["singapore","hong-kong","malaysia","taiwan","china"],
  "ib-arabic": ["uae","saudi-arabia","qatar","bahrain","egypt","jordan","oman","kuwait","lebanon","morocco","tunisia"],
  "ib-hindi": ["uae","uk","nepal","bangladesh"],
  "igcse-french": ["uk","france","belgium","switzerland","canada","morocco","tunisia","senegal","ivory-coast","luxembourg"],
  "igcse-spanish": ["uk","spain","usa","mexico","argentina","colombia","chile","peru","ecuador","costa-rica","panama","uruguay"],
  "igcse-german": ["germany","austria","switzerland","luxembourg"],
  "igcse-chinese": ["singapore","hong-kong","malaysia","taiwan","china"],
  "igcse-arabic": ["uae","saudi-arabia","qatar","bahrain","egypt","jordan","oman","kuwait","lebanon","morocco","tunisia"],
  "igcse-hindi": ["uae","uk","nepal","bangladesh"],
};

const isLanguageRole = (slug: string) => slug in LANGUAGE_PLACEMENT;
const nonLangRoles = roles.filter(r => !isLanguageRole(r.slug));

// ALL tiers now get all 64 non-language roles (expanded from limited sets)
function getRolesForCountry(country: Country): Role[] {
  const base = [...nonLangRoles];
  const langs = roles.filter(r => LANGUAGE_PLACEMENT[r.slug]?.includes(country.slug));
  const slugs = new Set(base.map(r => r.slug));
  for (const l of langs) if (!slugs.has(l.slug)) base.push(l);
  return base;
}

interface PageMeta {
  slug: string; path: string; segments: string[]; pageType: string; tier: string | null;
  country: string | null; countryCode: string | null; programme: string | null;
  roleSlug: string | null; roleName: string | null; city: string | null;
  hreflangCode: string | null; hreflangCluster: string | null;
  title: string; metaDescription: string; h1: string; ogLocale: string;
}

const pages: PageMeta[] = [];
const registry: Array<{ slug: string; status: string; datePosted: string; identifier: string }> = [];
const today = new Date().toISOString().slice(0, 10);

// Master hub
pages.push({
  slug: "tutor-jobs", path: "/tutor-jobs/", segments: [], pageType: "master-hub", tier: null,
  country: null, countryCode: null, programme: null, roleSlug: null, roleName: null, city: null,
  hreflangCode: null, hreflangCluster: null,
  title: "Tutor Jobs – Teach IB & IGCSE Online | IB Gram",
  metaDescription: "We're hiring IB and IGCSE tutors worldwide. Online, flexible hours, from US$15/hr. Apply in 3 minutes.",
  h1: "We're hiring IB and IGCSE tutors worldwide",
  ogLocale: "en_GB",
});

// Country hubs
for (const c of countries) {
  pages.push({
    slug: `tutor-jobs-${c.slug}`, path: `/tutor-jobs/${c.slug}/`, segments: [c.slug],
    pageType: "country-hub", tier: c.tier, country: c.slug, countryCode: c.code,
    programme: null, roleSlug: null, roleName: null, city: null,
    hreflangCode: c.hreflang, hreflangCluster: "country-hubs",
    title: `Tutor Jobs in ${c.name} – Teach IB & IGCSE Online | IB Gram`,
    metaDescription: `We're hiring IB and IGCSE tutors in ${c.name}. Online, flexible hours, from US$15/hr. Apply in 3 minutes.`,
    h1: `We're hiring IB and IGCSE tutors in ${c.name}`,
    ogLocale: c.ogLocale,
  });
}

// Programme hubs (IB + IGCSE for all countries)
for (const c of countries) {
  for (const prog of ["ib", "igcse"]) {
    const label = prog === "ib" ? "IB" : "IGCSE";
    pages.push({
      slug: `tutor-jobs-${c.slug}-${prog}`, path: `/tutor-jobs/${c.slug}/${prog}/`, segments: [c.slug, prog],
      pageType: "programme-hub", tier: c.tier, country: c.slug, countryCode: c.code,
      programme: prog, roleSlug: null, roleName: null, city: null,
      hreflangCode: c.hreflang, hreflangCluster: null,
      title: `${label} Tutor Jobs in ${c.name} – Teach Online | IB Gram`,
      metaDescription: `We're hiring ${label} tutors in ${c.name}. Online, flexible hours, from US$15/hr. Apply in 3 minutes.`,
      h1: `We're hiring ${label} tutors in ${c.name}`,
      ogLocale: c.ogLocale,
    });
  }
}

// Global subject hubs
const roleCountryCount = new Map<string, number>();
for (const c of countries) {
  for (const r of getRolesForCountry(c)) {
    roleCountryCount.set(r.slug, (roleCountryCount.get(r.slug) ?? 0) + 1);
  }
}
for (const r of roles) {
  if ((roleCountryCount.get(r.slug) ?? 0) >= 3) {
    pages.push({
      slug: `tutor-jobs-${r.slug}`, path: `/tutor-jobs/${r.slug}/`, segments: [r.slug],
      pageType: "subject-hub", tier: null, country: null, countryCode: null,
      programme: r.programme, roleSlug: r.slug, roleName: r.name, city: null,
      hreflangCode: null, hreflangCluster: null,
      title: `${r.name} Tutor Jobs – Teach Online Worldwide | IB Gram`,
      metaDescription: `We're hiring ${r.name} tutors worldwide. Online, flexible hours, from US$15/hr. Apply in 3 minutes.`,
      h1: `We're hiring ${r.name} tutors worldwide`,
      ogLocale: "en_GB",
    });
  }
}

// LEAF pages (country × role)
for (const c of countries) {
  const countryRoles = getRolesForCountry(c);
  for (const r of countryRoles) {
    const slug = `tutor-jobs-${c.slug}-${r.slug}`;
    const path = `/tutor-jobs/${c.slug}/${r.slug}/`;
    pages.push({
      slug, path, segments: [c.slug, r.slug],
      pageType: "leaf", tier: c.tier, country: c.slug, countryCode: c.code,
      programme: r.programme, roleSlug: r.slug, roleName: r.name, city: null,
      hreflangCode: c.hreflang, hreflangCluster: r.slug,
      title: `${r.name} Tutor Jobs ${c.name} – Online, From $15/hr | IB Gram`,
      metaDescription: `We're hiring online ${r.name} tutors in ${c.name}. From US$15/hr, your own hours. Apply in 3 minutes.`,
      h1: `We're hiring online ${r.name} tutors in ${c.name}`,
      ogLocale: c.ogLocale,
    });
    registry.push({ slug, status: "open", datePosted: today, identifier: `${c.code}-${r.slug.toUpperCase()}` });
  }
}

// City-level pages for Tier A countries
const TIER_A_CITIES: Record<string, Array<{ slug: string; name: string }>> = {
  uk: [
    { slug: "london", name: "London" }, { slug: "manchester", name: "Manchester" },
    { slug: "birmingham", name: "Birmingham" }, { slug: "edinburgh", name: "Edinburgh" },
    { slug: "bristol", name: "Bristol" }, { slug: "leeds", name: "Leeds" },
    { slug: "cambridge", name: "Cambridge" }, { slug: "oxford", name: "Oxford" },
    { slug: "liverpool", name: "Liverpool" }, { slug: "glasgow", name: "Glasgow" },
    { slug: "cardiff", name: "Cardiff" }, { slug: "bath", name: "Bath" },
    { slug: "nottingham", name: "Nottingham" }, { slug: "sheffield", name: "Sheffield" },
    { slug: "newcastle", name: "Newcastle" }, { slug: "reading", name: "Reading" },
    { slug: "exeter", name: "Exeter" }, { slug: "southampton", name: "Southampton" },
    { slug: "brighton", name: "Brighton" }, { slug: "coventry", name: "Coventry" },
  ],
  usa: [
    { slug: "new-york", name: "New York" }, { slug: "los-angeles", name: "Los Angeles" },
    { slug: "chicago", name: "Chicago" }, { slug: "houston", name: "Houston" },
    { slug: "san-francisco", name: "San Francisco" }, { slug: "boston", name: "Boston" },
    { slug: "miami", name: "Miami" }, { slug: "seattle", name: "Seattle" },
    { slug: "washington-dc", name: "Washington DC" }, { slug: "dallas", name: "Dallas" },
    { slug: "atlanta", name: "Atlanta" }, { slug: "san-diego", name: "San Diego" },
    { slug: "philadelphia", name: "Philadelphia" }, { slug: "phoenix", name: "Phoenix" },
    { slug: "denver", name: "Denver" }, { slug: "austin", name: "Austin" },
    { slug: "portland", name: "Portland" }, { slug: "las-vegas", name: "Las Vegas" },
    { slug: "nashville", name: "Nashville" }, { slug: "charlotte", name: "Charlotte" },
  ],
  australia: [
    { slug: "sydney", name: "Sydney" }, { slug: "melbourne", name: "Melbourne" },
    { slug: "brisbane", name: "Brisbane" }, { slug: "perth", name: "Perth" },
    { slug: "adelaide", name: "Adelaide" }, { slug: "canberra", name: "Canberra" },
    { slug: "gold-coast", name: "Gold Coast" }, { slug: "hobart", name: "Hobart" },
    { slug: "darwin", name: "Darwin" }, { slug: "newcastle-au", name: "Newcastle" },
    { slug: "wollongong", name: "Wollongong" }, { slug: "cairns", name: "Cairns" },
  ],
  canada: [
    { slug: "toronto", name: "Toronto" }, { slug: "vancouver", name: "Vancouver" },
    { slug: "montreal", name: "Montreal" }, { slug: "calgary", name: "Calgary" },
    { slug: "ottawa", name: "Ottawa" }, { slug: "edmonton", name: "Edmonton" },
    { slug: "winnipeg", name: "Winnipeg" }, { slug: "victoria", name: "Victoria" },
    { slug: "halifax", name: "Halifax" }, { slug: "quebec-city", name: "Quebec City" },
    { slug: "saskatoon", name: "Saskatoon" }, { slug: "kitchener", name: "Kitchener" },
  ],
  uae: [
    { slug: "dubai", name: "Dubai" }, { slug: "abu-dhabi", name: "Abu Dhabi" },
    { slug: "sharjah", name: "Sharjah" }, { slug: "al-ain", name: "Al Ain" },
    { slug: "ajman", name: "Ajman" }, { slug: "ras-al-khaimah", name: "Ras Al Khaimah" },
    { slug: "fujairah", name: "Fujairah" }, { slug: "umm-al-quwain", name: "Umm Al Quwain" },
  ],
  singapore: [
    { slug: "central", name: "Central Singapore" }, { slug: "east", name: "East Singapore" },
    { slug: "west", name: "West Singapore" }, { slug: "north", name: "North Singapore" },
  ],
  "hong-kong": [
    { slug: "central-hk", name: "Central & Western" }, { slug: "kowloon", name: "Kowloon" },
    { slug: "new-territories", name: "New Territories" }, { slug: "island-south", name: "Island South" },
  ],
};

// Tier B/C cities: major cities for countries with significant IB/IGCSE presence
const TIER_BC_CITIES: Record<string, Array<{ slug: string; name: string }>> = {
  germany: [
    { slug: "berlin", name: "Berlin" }, { slug: "munich", name: "Munich" },
    { slug: "hamburg", name: "Hamburg" }, { slug: "frankfurt", name: "Frankfurt" },
    { slug: "cologne", name: "Cologne" }, { slug: "stuttgart", name: "Stuttgart" },
    { slug: "dusseldorf", name: "Düsseldorf" }, { slug: "hanover", name: "Hanover" },
    { slug: "leipzig", name: "Leipzig" }, { slug: "nuremberg", name: "Nuremberg" },
    { slug: "bonn", name: "Bonn" }, { slug: "essen", name: "Essen" },
    { slug: "bremen", name: "Bremen" }, { slug: "dresden", name: "Dresden" },
  ],
  france: [
    { slug: "paris", name: "Paris" }, { slug: "lyon", name: "Lyon" },
    { slug: "marseille", name: "Marseille" }, { slug: "toulouse", name: "Toulouse" },
    { slug: "nice", name: "Nice" }, { slug: "strasbourg", name: "Strasbourg" },
    { slug: "bordeaux", name: "Bordeaux" }, { slug: "lille", name: "Lille" },
    { slug: "nantes", name: "Nantes" }, { slug: "montpellier", name: "Montpellier" },
    { slug: "rennes", name: "Rennes" }, { slug: "grenoble", name: "Grenoble" },
  ],
  netherlands: [
    { slug: "amsterdam", name: "Amsterdam" }, { slug: "rotterdam", name: "Rotterdam" },
    { slug: "the-hague", name: "The Hague" }, { slug: "utrecht", name: "Utrecht" },
    { slug: "eindhoven", name: "Eindhoven" }, { slug: "groningen", name: "Groningen" },
    { slug: "leiden", name: "Leiden" }, { slug: "delft", name: "Delft" },
    { slug: "tilburg", name: "Tilburg" }, { slug: "breda", name: "Breda" },
  ],
  japan: [
    { slug: "tokyo", name: "Tokyo" }, { slug: "osaka", name: "Osaka" },
    { slug: "yokohama", name: "Yokohama" }, { slug: "nagoya", name: "Nagoya" },
    { slug: "kyoto", name: "Kyoto" }, { slug: "kobe", name: "Kobe" },
    { slug: "fukuoka", name: "Fukuoka" }, { slug: "sapporo", name: "Sapporo" },
    { slug: "sendai", name: "Sendai" }, { slug: "hiroshima", name: "Hiroshima" },
  ],
  "south-korea": [
    { slug: "seoul", name: "Seoul" }, { slug: "busan", name: "Busan" },
    { slug: "incheon", name: "Incheon" }, { slug: "daegu", name: "Daegu" },
    { slug: "daejeon", name: "Daejeon" }, { slug: "gwangju", name: "Gwangju" },
    { slug: "suwon", name: "Suwon" }, { slug: "ulsan", name: "Ulsan" },
    { slug: "changwon", name: "Changwon" }, { slug: "jeju", name: "Jeju" },
  ],
  switzerland: [
    { slug: "zurich", name: "Zurich" }, { slug: "geneva", name: "Geneva" },
    { slug: "basel", name: "Basel" }, { slug: "bern", name: "Bern" },
    { slug: "lausanne", name: "Lausanne" }, { slug: "lucerne", name: "Lucerne" },
    { slug: "winterthur", name: "Winterthur" }, { slug: "st-gallen", name: "St. Gallen" },
    { slug: "lugano", name: "Lugano" },
  ],
  spain: [
    { slug: "madrid", name: "Madrid" }, { slug: "barcelona", name: "Barcelona" },
    { slug: "valencia", name: "Valencia" }, { slug: "seville", name: "Seville" },
    { slug: "malaga", name: "Málaga" }, { slug: "bilbao", name: "Bilbao" },
    { slug: "granada", name: "Granada" }, { slug: "alicante", name: "Alicante" },
    { slug: "zaragoza", name: "Zaragoza" }, { slug: "palma", name: "Palma de Mallorca" },
  ],
  italy: [
    { slug: "rome", name: "Rome" }, { slug: "milan", name: "Milan" },
    { slug: "turin", name: "Turin" }, { slug: "florence", name: "Florence" },
    { slug: "naples", name: "Naples" }, { slug: "bologna", name: "Bologna" },
    { slug: "venice", name: "Venice" }, { slug: "genoa", name: "Genoa" },
    { slug: "palermo", name: "Palermo" }, { slug: "catania", name: "Catania" },
  ],
  ireland: [
    { slug: "dublin", name: "Dublin" }, { slug: "cork", name: "Cork" },
    { slug: "galway", name: "Galway" }, { slug: "limerick", name: "Limerick" },
    { slug: "waterford", name: "Waterford" }, { slug: "drogheda", name: "Drogheda" },
    { slug: "kilkenny", name: "Kilkenny" },
  ],
  sweden: [
    { slug: "stockholm", name: "Stockholm" }, { slug: "gothenburg", name: "Gothenburg" },
    { slug: "malmo", name: "Malmö" }, { slug: "uppsala", name: "Uppsala" },
    { slug: "linkoping", name: "Linköping" }, { slug: "lund", name: "Lund" },
    { slug: "norrkoping", name: "Norrköping" },
  ],
  norway: [
    { slug: "oslo", name: "Oslo" }, { slug: "bergen", name: "Bergen" },
    { slug: "trondheim", name: "Trondheim" }, { slug: "stavanger", name: "Stavanger" },
    { slug: "kristiansand", name: "Kristiansand" }, { slug: "tromso", name: "Tromsø" },
    { slug: "drammen", name: "Drammen" },
  ],
  denmark: [
    { slug: "copenhagen", name: "Copenhagen" }, { slug: "aarhus", name: "Aarhus" },
    { slug: "odense", name: "Odense" }, { slug: "aalborg", name: "Aalborg" },
    { slug: "esbjerg", name: "Esbjerg" }, { slug: "roskilde", name: "Roskilde" },
    { slug: "kolding", name: "Kolding" },
  ],
  belgium: [
    { slug: "brussels", name: "Brussels" }, { slug: "antwerp", name: "Antwerp" },
    { slug: "ghent", name: "Ghent" }, { slug: "bruges", name: "Bruges" },
  ],
  austria: [
    { slug: "vienna", name: "Vienna" }, { slug: "salzburg", name: "Salzburg" },
    { slug: "innsbruck", name: "Innsbruck" }, { slug: "graz", name: "Graz" },
  ],
  "new-zealand": [
    { slug: "auckland", name: "Auckland" }, { slug: "wellington", name: "Wellington" },
    { slug: "christchurch", name: "Christchurch" }, { slug: "queenstown", name: "Queenstown" },
  ],
  "south-africa": [
    { slug: "cape-town", name: "Cape Town" }, { slug: "johannesburg", name: "Johannesburg" },
    { slug: "durban", name: "Durban" }, { slug: "pretoria", name: "Pretoria" },
  ],
  qatar: [
    { slug: "doha", name: "Doha" }, { slug: "al-wakrah", name: "Al Wakrah" },
    { slug: "al-khor", name: "Al Khor" }, { slug: "lusail", name: "Lusail" },
  ],
  bahrain: [
    { slug: "manama", name: "Manama" }, { slug: "muharraq", name: "Muharraq" },
    { slug: "riffa", name: "Riffa" },
  ],
  kuwait: [
    { slug: "kuwait-city", name: "Kuwait City" }, { slug: "hawalli", name: "Hawalli" },
    { slug: "salmiya", name: "Salmiya" },
  ],
  "saudi-arabia": [
    { slug: "riyadh", name: "Riyadh" }, { slug: "jeddah", name: "Jeddah" },
    { slug: "dhahran", name: "Dhahran" }, { slug: "mecca", name: "Mecca" },
    { slug: "medina", name: "Medina" }, { slug: "dammam", name: "Dammam" },
  ],
  malaysia: [
    { slug: "kuala-lumpur", name: "Kuala Lumpur" }, { slug: "penang", name: "Penang" },
    { slug: "johor-bahru", name: "Johor Bahru" }, { slug: "kota-kinabalu", name: "Kota Kinabalu" },
  ],
  thailand: [
    { slug: "bangkok", name: "Bangkok" }, { slug: "chiang-mai", name: "Chiang Mai" },
    { slug: "phuket", name: "Phuket" }, { slug: "pattaya", name: "Pattaya" },
  ],
  indonesia: [
    { slug: "jakarta", name: "Jakarta" }, { slug: "surabaya", name: "Surabaya" },
    { slug: "bali", name: "Bali" }, { slug: "bandung", name: "Bandung" },
  ],
  philippines: [
    { slug: "manila", name: "Manila" }, { slug: "cebu", name: "Cebu" },
    { slug: "davao", name: "Davao" }, { slug: "makati", name: "Makati" },
  ],
  egypt: [
    { slug: "cairo", name: "Cairo" }, { slug: "alexandria", name: "Alexandria" },
    { slug: "giza", name: "Giza" }, { slug: "sharm-el-sheikh", name: "Sharm El Sheikh" },
  ],
  kenya: [
    { slug: "nairobi", name: "Nairobi" }, { slug: "mombasa", name: "Mombasa" },
    { slug: "kisumu", name: "Kisumu" }, { slug: "nakuru", name: "Nakuru" },
  ],
  nigeria: [
    { slug: "lagos", name: "Lagos" }, { slug: "abuja", name: "Abuja" },
    { slug: "port-harcourt", name: "Port Harcourt" }, { slug: "ibadan", name: "Ibadan" },
  ],
  pakistan: [
    { slug: "karachi", name: "Karachi" }, { slug: "lahore", name: "Lahore" },
    { slug: "islamabad", name: "Islamabad" }, { slug: "rawalpindi", name: "Rawalpindi" },
  ],
  vietnam: [
    { slug: "ho-chi-minh", name: "Ho Chi Minh City" }, { slug: "hanoi", name: "Hanoi" },
    { slug: "da-nang", name: "Da Nang" },
  ],
  poland: [
    { slug: "warsaw", name: "Warsaw" }, { slug: "krakow", name: "Kraków" },
    { slug: "wroclaw", name: "Wrocław" }, { slug: "gdansk", name: "Gdańsk" },
  ],
  "czech-republic": [
    { slug: "prague", name: "Prague" }, { slug: "brno", name: "Brno" },
  ],
  portugal: [
    { slug: "lisbon", name: "Lisbon" }, { slug: "porto", name: "Porto" },
  ],
  oman: [
    { slug: "muscat", name: "Muscat" }, { slug: "salalah", name: "Salalah" },
  ],
  jordan: [
    { slug: "amman", name: "Amman" }, { slug: "aqaba", name: "Aqaba" },
  ],
  mexico: [
    { slug: "mexico-city", name: "Mexico City" }, { slug: "guadalajara", name: "Guadalajara" },
    { slug: "monterrey", name: "Monterrey" }, { slug: "cancun", name: "Cancún" },
    { slug: "puebla", name: "Puebla" },
  ],
  brazil: [
    { slug: "sao-paulo", name: "São Paulo" }, { slug: "rio-de-janeiro", name: "Rio de Janeiro" },
    { slug: "brasilia", name: "Brasília" }, { slug: "belo-horizonte", name: "Belo Horizonte" },
    { slug: "curitiba", name: "Curitiba" },
  ],
  china: [
    { slug: "shanghai", name: "Shanghai" }, { slug: "beijing", name: "Beijing" },
    { slug: "guangzhou", name: "Guangzhou" }, { slug: "shenzhen", name: "Shenzhen" },
    { slug: "chengdu", name: "Chengdu" }, { slug: "hangzhou", name: "Hangzhou" },
  ],
  taiwan: [
    { slug: "taipei", name: "Taipei" }, { slug: "kaohsiung", name: "Kaohsiung" },
    { slug: "taichung", name: "Taichung" }, { slug: "tainan", name: "Tainan" },
  ],
};

const TIER_D_CITIES: Record<string, Array<{ slug: string; name: string }>> = {
  "sri-lanka": [{ slug: "colombo", name: "Colombo" }, { slug: "kandy", name: "Kandy" }, { slug: "galle", name: "Galle" }],
  finland: [{ slug: "helsinki", name: "Helsinki" }, { slug: "tampere", name: "Tampere" }, { slug: "turku", name: "Turku" }],
  argentina: [{ slug: "buenos-aires", name: "Buenos Aires" }, { slug: "cordoba", name: "Córdoba" }, { slug: "rosario", name: "Rosario" }],
  colombia: [{ slug: "bogota", name: "Bogotá" }, { slug: "medellin", name: "Medellín" }, { slug: "cali", name: "Cali" }],
  chile: [{ slug: "santiago", name: "Santiago" }, { slug: "valparaiso", name: "Valparaíso" }, { slug: "concepcion", name: "Concepción" }],
  peru: [{ slug: "lima", name: "Lima" }, { slug: "arequipa", name: "Arequipa" }, { slug: "cusco", name: "Cusco" }],
  ecuador: [{ slug: "quito", name: "Quito" }, { slug: "guayaquil", name: "Guayaquil" }, { slug: "cuenca", name: "Cuenca" }],
  "costa-rica": [{ slug: "san-jose", name: "San José" }, { slug: "heredia", name: "Heredia" }],
  panama: [{ slug: "panama-city", name: "Panama City" }, { slug: "colon", name: "Colón" }],
  uruguay: [{ slug: "montevideo", name: "Montevideo" }, { slug: "punta-del-este", name: "Punta del Este" }],
  greece: [{ slug: "athens", name: "Athens" }, { slug: "thessaloniki", name: "Thessaloniki" }, { slug: "heraklion", name: "Heraklion" }],
  hungary: [{ slug: "budapest", name: "Budapest" }, { slug: "debrecen", name: "Debrecen" }],
  romania: [{ slug: "bucharest", name: "Bucharest" }, { slug: "cluj-napoca", name: "Cluj-Napoca" }, { slug: "timisoara", name: "Timișoara" }],
  croatia: [{ slug: "zagreb", name: "Zagreb" }, { slug: "split", name: "Split" }, { slug: "dubrovnik", name: "Dubrovnik" }],
  bulgaria: [{ slug: "sofia", name: "Sofia" }, { slug: "plovdiv", name: "Plovdiv" }],
  slovakia: [{ slug: "bratislava", name: "Bratislava" }, { slug: "kosice", name: "Košice" }],
  slovenia: [{ slug: "ljubljana", name: "Ljubljana" }, { slug: "maribor", name: "Maribor" }],
  lithuania: [{ slug: "vilnius", name: "Vilnius" }, { slug: "kaunas", name: "Kaunas" }],
  latvia: [{ slug: "riga", name: "Riga" }, { slug: "daugavpils", name: "Daugavpils" }],
  estonia: [{ slug: "tallinn", name: "Tallinn" }, { slug: "tartu", name: "Tartu" }],
  luxembourg: [{ slug: "luxembourg-city", name: "Luxembourg City" }],
  malta: [{ slug: "valletta", name: "Valletta" }, { slug: "sliema", name: "Sliema" }],
  cyprus: [{ slug: "nicosia", name: "Nicosia" }, { slug: "limassol", name: "Limassol" }, { slug: "larnaca", name: "Larnaca" }],
  iceland: [{ slug: "reykjavik", name: "Reykjavik" }],
  cambodia: [{ slug: "phnom-penh", name: "Phnom Penh" }, { slug: "siem-reap", name: "Siem Reap" }],
  myanmar: [{ slug: "yangon", name: "Yangon" }, { slug: "mandalay", name: "Mandalay" }],
  laos: [{ slug: "vientiane", name: "Vientiane" }, { slug: "luang-prabang", name: "Luang Prabang" }],
  mongolia: [{ slug: "ulaanbaatar", name: "Ulaanbaatar" }],
  nepal: [{ slug: "kathmandu", name: "Kathmandu" }, { slug: "pokhara", name: "Pokhara" }],
  bangladesh: [{ slug: "dhaka", name: "Dhaka" }, { slug: "chittagong", name: "Chittagong" }, { slug: "sylhet", name: "Sylhet" }],
  uzbekistan: [{ slug: "tashkent", name: "Tashkent" }, { slug: "samarkand", name: "Samarkand" }],
  kazakhstan: [{ slug: "almaty", name: "Almaty" }, { slug: "astana", name: "Astana" }],
  ghana: [{ slug: "accra", name: "Accra" }, { slug: "kumasi", name: "Kumasi" }],
  tanzania: [{ slug: "dar-es-salaam", name: "Dar es Salaam" }, { slug: "arusha", name: "Arusha" }],
  uganda: [{ slug: "kampala", name: "Kampala" }, { slug: "entebbe", name: "Entebbe" }],
  ethiopia: [{ slug: "addis-ababa", name: "Addis Ababa" }, { slug: "dire-dawa", name: "Dire Dawa" }],
  morocco: [{ slug: "casablanca", name: "Casablanca" }, { slug: "marrakech", name: "Marrakech" }, { slug: "rabat", name: "Rabat" }],
  tunisia: [{ slug: "tunis", name: "Tunis" }, { slug: "sousse", name: "Sousse" }],
  senegal: [{ slug: "dakar", name: "Dakar" }, { slug: "saint-louis", name: "Saint-Louis" }],
  "ivory-coast": [{ slug: "abidjan", name: "Abidjan" }, { slug: "yamoussoukro", name: "Yamoussoukro" }],
  mozambique: [{ slug: "maputo", name: "Maputo" }, { slug: "beira", name: "Beira" }],
  zambia: [{ slug: "lusaka", name: "Lusaka" }, { slug: "livingstone", name: "Livingstone" }],
  zimbabwe: [{ slug: "harare", name: "Harare" }, { slug: "bulawayo", name: "Bulawayo" }],
  botswana: [{ slug: "gaborone", name: "Gaborone" }, { slug: "francistown", name: "Francistown" }],
  namibia: [{ slug: "windhoek", name: "Windhoek" }, { slug: "swakopmund", name: "Swakopmund" }],
  mauritius: [{ slug: "port-louis", name: "Port Louis" }, { slug: "curepipe", name: "Curepipe" }],
  rwanda: [{ slug: "kigali", name: "Kigali" }, { slug: "butare", name: "Butare" }],
  lebanon: [{ slug: "beirut", name: "Beirut" }, { slug: "tripoli", name: "Tripoli" }],
  turkey: [{ slug: "istanbul", name: "Istanbul" }, { slug: "ankara", name: "Ankara" }, { slug: "izmir", name: "Izmir" }, { slug: "antalya", name: "Antalya" }],
  israel: [{ slug: "tel-aviv", name: "Tel Aviv" }, { slug: "jerusalem", name: "Jerusalem" }, { slug: "haifa", name: "Haifa" }],
};

// Core 10 roles for city pages
const CITY_CORE_ROLES = ["ib-maths-aa","ib-physics","ib-chemistry","ib-economics","ib-biology","ib-english-a-lang-lit","igcse-maths","igcse-physics","igcse-biology","igcse-english-first-language"];

const ALL_CITY_MAPS = { ...TIER_A_CITIES, ...TIER_BC_CITIES, ...TIER_D_CITIES };

for (const [countrySlug, cities] of Object.entries(ALL_CITY_MAPS)) {
  const c = countries.find(x => x.slug === countrySlug)!;
  for (const city of cities) {
    // City hub
    pages.push({
      slug: `tutor-jobs-${countrySlug}-${city.slug}`, path: `/tutor-jobs/${countrySlug}/${city.slug}/`,
      segments: [countrySlug, city.slug],
      pageType: "city-hub", tier: c.tier, country: countrySlug, countryCode: c.code,
      programme: null, roleSlug: null, roleName: null, city: city.slug,
      hreflangCode: c.hreflang, hreflangCluster: null,
      title: `Tutor Jobs in ${city.name} – IB & IGCSE | IB Gram`,
      metaDescription: `We're hiring IB and IGCSE tutors in ${city.name}, ${c.name}. Online and local. Apply in 3 minutes.`,
      h1: `We're hiring IB and IGCSE tutors in ${city.name}`,
      ogLocale: c.ogLocale,
    });

    // City leaf pages (8 core roles per city)
    for (const roleSlug of CITY_CORE_ROLES) {
      const r = roles.find(x => x.slug === roleSlug)!;
      const slug = `tutor-jobs-${countrySlug}-${city.slug}-${roleSlug}`;
      pages.push({
        slug, path: `/tutor-jobs/${countrySlug}/${city.slug}/${roleSlug}/`,
        segments: [countrySlug, city.slug, roleSlug],
        pageType: "city-leaf", tier: c.tier, country: countrySlug, countryCode: c.code,
        programme: r.programme, roleSlug, roleName: r.name, city: city.slug,
        hreflangCode: c.hreflang, hreflangCluster: null,
        title: `${r.name} Tutor in ${city.name} – From $15/hr | IB Gram`,
        metaDescription: `We're hiring ${r.name} tutors in ${city.name}, ${c.name}. Online and local, from US$15/hr. Apply now.`,
        h1: `We're hiring ${r.name} tutors in ${city.name}`,
        ogLocale: c.ogLocale,
      });
      registry.push({ slug, status: "open", datePosted: today, identifier: `${c.code}-${city.slug.toUpperCase()}-${roleSlug.toUpperCase()}` });
    }
  }
}

// India pages
const INDIA_CITIES = ["delhi","gurgaon","noida","mumbai","bengaluru","pune","hyderabad","chennai","kolkata","ahmedabad","lucknow","jaipur","chandigarh","kochi","indore","bhopal","coimbatore","nagpur","vizag","mysuru"];
const INDIA_CORE_ROLES = ["ib-maths-aa","ib-maths-ai","ib-physics","ib-chemistry","ib-biology","ib-economics","ib-psychology","ib-computer-science","ib-english-a-lang-lit","ib-tok","ib-hindi","igcse-maths","igcse-physics","igcse-chemistry","igcse-biology","igcse-english-first-language","igcse-esl","igcse-computer-science","myp-maths","myp-sciences"];

// India hub
pages.push({
  slug: "tutor-jobs-india", path: "/tutor-jobs/india/", segments: ["india"],
  pageType: "india-hub", tier: null, country: "india", countryCode: "IN",
  programme: null, roleSlug: null, roleName: null, city: null,
  hreflangCode: "en-IN", hreflangCluster: "country-hubs",
  title: "Tutor Jobs in India – Teach IB & IGCSE | IB Gram",
  metaDescription: "We're hiring IB and IGCSE tutors across India. Online and home tuition, from ₹1,250/hr. Apply in 3 minutes.",
  h1: "We're hiring IB and IGCSE tutors across India",
  ogLocale: "en_IN",
});

// India city hubs
for (const city of INDIA_CITIES) {
  const cityName = city.charAt(0).toUpperCase() + city.slice(1);
  pages.push({
    slug: `tutor-jobs-india-${city}`, path: `/tutor-jobs/india/${city}/`, segments: ["india", city],
    pageType: "india-city-hub", tier: null, country: "india", countryCode: "IN",
    programme: null, roleSlug: null, roleName: null, city,
    hreflangCode: "en-IN", hreflangCluster: null,
    title: `Tutor Jobs in ${cityName} – IB & IGCSE Home Tuition | IB Gram`,
    metaDescription: `We're hiring IB and IGCSE tutors in ${cityName}. Home and online tuition. Apply in 3 minutes.`,
    h1: `We're hiring IB and IGCSE tutors in ${cityName}`,
    ogLocale: "en_IN",
  });
}

// India online role leaves (all core roles)
for (const roleSlug of INDIA_CORE_ROLES) {
  const role = roles.find(r => r.slug === roleSlug)!;
  const slug = `tutor-jobs-india-${roleSlug}`;
  pages.push({
    slug, path: `/tutor-jobs/india/${roleSlug}/`, segments: ["india", roleSlug],
    pageType: "india-leaf", tier: null, country: "india", countryCode: "IN",
    programme: role.programme, roleSlug, roleName: role.name, city: null,
    hreflangCode: "en-IN", hreflangCluster: roleSlug,
    title: `${role.name} Tutor Jobs India – Online, Apply Now | IB Gram`,
    metaDescription: `We're hiring online ${role.name} tutors in India. Apply in 3 minutes.`,
    h1: `We're hiring online ${role.name} tutors in India`,
    ogLocale: "en_IN",
  });
  registry.push({ slug, status: "open", datePosted: today, identifier: `IN-${roleSlug.toUpperCase()}` });
}

// India city × role leaves (all 20 cities × 8 core roles each)
const INDIA_CITY_ROLES = ["ib-maths-aa","ib-physics","ib-chemistry","ib-economics","igcse-maths","igcse-physics","igcse-english-first-language","igcse-biology"];
for (const city of INDIA_CITIES) {
  const cityName = city.charAt(0).toUpperCase() + city.slice(1);
  for (const roleSlug of INDIA_CITY_ROLES) {
    const role = roles.find(r => r.slug === roleSlug)!;
    const slug = `tutor-jobs-india-${city}-${roleSlug}`;
    pages.push({
      slug, path: `/tutor-jobs/india/${city}/${roleSlug}/`, segments: ["india", city, roleSlug],
      pageType: "india-leaf", tier: null, country: "india", countryCode: "IN",
      programme: role.programme, roleSlug, roleName: role.name, city,
      hreflangCode: "en-IN", hreflangCluster: null,
      title: `${role.name} Home Tutor in ${cityName} – IB Gram`,
      metaDescription: `We're hiring ${role.name} home tutors in ${cityName}. Apply in 3 minutes.`,
      h1: `We're hiring ${role.name} home tutors in ${cityName}`,
      ogLocale: "en_IN",
    });
    registry.push({ slug, status: "open", datePosted: today, identifier: `IN-${city.toUpperCase()}-${roleSlug.toUpperCase()}` });
  }
}

// Time-slot India leaves
const TIME_SLOTS = [
  { slug: "tutor-jobs-india-senior-examiner", name: "Senior IB Examiner Tutor", h1: "We're hiring senior IB examiners and moderators as tutors in India" },
  { slug: "tutor-jobs-india-weekend-tutor", name: "Weekend IB/IGCSE Tutor", h1: "We're hiring weekend IB and IGCSE tutors in India" },
  { slug: "tutor-jobs-india-ia-ee-mentor", name: "IA & Extended Essay Mentor", h1: "We're hiring IB IA and Extended Essay coursework mentors in India" },
  { slug: "tutor-jobs-india-uk-evening", name: "Late-Evening Tutor (UK/Europe)", h1: "We're hiring late-evening tutors for UK and Europe students" },
  { slug: "tutor-jobs-india-asia-afternoon", name: "Afternoon Tutor (SG/HK/AU)", h1: "We're hiring afternoon tutors for Singapore, Hong Kong and Australia students" },
  { slug: "tutor-jobs-india-gulf-evening", name: "Gulf Evening Tutor", h1: "We're hiring early-evening tutors for Gulf students" },
];
for (const ts of TIME_SLOTS) {
  pages.push({
    slug: ts.slug, path: `/tutor-jobs/india/${ts.slug.replace("tutor-jobs-india-","")}/`,
    segments: ["india", ts.slug.replace("tutor-jobs-india-","")],
    pageType: "india-leaf", tier: null, country: "india", countryCode: "IN",
    programme: "ib", roleSlug: null, roleName: ts.name, city: null,
    hreflangCode: "en-IN", hreflangCluster: null,
    title: `${ts.name} Jobs India – IB Gram`,
    metaDescription: `We're hiring: ${ts.name}. Online, flexible. Apply in 3 minutes.`,
    h1: ts.h1,
    ogLocale: "en_IN",
  });
  registry.push({ slug: ts.slug, status: "open", datePosted: today, identifier: `IN-${ts.slug.replace("tutor-jobs-india-","").toUpperCase()}` });
}

// Write outputs
writeFileSync(resolve(LIB, "pages-data.json"), JSON.stringify(pages, null, 1), "utf-8");
writeFileSync(resolve(LIB, "registry.json"), JSON.stringify(registry, null, 1), "utf-8");

// Summary
const hubCount = pages.filter(p => p.pageType.includes("hub")).length;
const intlLeaves = pages.filter(p => p.pageType === "leaf").length;
const cityLeaves = pages.filter(p => p.pageType === "city-leaf").length;
const indiaLeaves = pages.filter(p => p.pageType === "india-leaf").length;
console.log(`Matrix built: ${pages.length} pages total`);
console.log(`  ${hubCount} hubs, ${intlLeaves} international leaves, ${cityLeaves} city leaves, ${indiaLeaves} India leaves`);
console.log(`  Registry: ${registry.length} entries`);
console.log(`  Written to: pages-data.json, registry.json`);
