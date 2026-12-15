import type { Option } from "@/components/ui/search-select";
import { isValidTimeZone } from "@/lib/sessions/timezone";

/**
 * The time zone picker's list, shared by the tutor's booking form and both
 * dashboards' "Your time zone" setting. Pure: no `"use client"`, no Prisma.
 */

/** Where most classes are taught, listed first. */
const FIRST = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Riyadh",
  "Asia/Qatar",
  "Asia/Kuwait",
  "Asia/Muscat",
  "Asia/Bahrain",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
];

/**
 * Country words for the search box. A zone id never names its country, so
 * without these a tutor typing "Portugal" or "USA" finds nothing.
 * ponytail: the common countries only; every other zone is still listed and found by city.
 */
const COUNTRY: Record<string, string> = {
  "Asia/Kolkata": "India",
  "Asia/Dubai": "UAE United Arab Emirates Abu Dhabi",
  "Asia/Riyadh": "Saudi Arabia KSA Jeddah",
  "Asia/Qatar": "Qatar Doha",
  "Asia/Kuwait": "Kuwait",
  "Asia/Muscat": "Oman",
  "Asia/Bahrain": "Bahrain",
  "Asia/Singapore": "Singapore",
  "Asia/Hong_Kong": "Hong Kong",
  "Asia/Kuala_Lumpur": "Malaysia",
  "Asia/Bangkok": "Thailand",
  "Asia/Jakarta": "Indonesia",
  "Asia/Manila": "Philippines",
  "Asia/Tokyo": "Japan",
  "Asia/Seoul": "South Korea",
  "Asia/Shanghai": "China",
  "Asia/Kathmandu": "Nepal",
  "Asia/Dhaka": "Bangladesh",
  "Asia/Karachi": "Pakistan",
  "Asia/Colombo": "Sri Lanka",
  "Asia/Amman": "Jordan",
  "Europe/Istanbul": "Turkey",
  "Africa/Cairo": "Egypt",
  "Africa/Johannesburg": "South Africa",
  "Africa/Nairobi": "Kenya",
  "Africa/Lagos": "Nigeria",
  "Europe/London": "UK United Kingdom England",
  "Europe/Dublin": "Ireland",
  "Europe/Lisbon": "Portugal",
  "Europe/Madrid": "Spain",
  "Europe/Paris": "France",
  "Europe/Berlin": "Germany",
  "Europe/Amsterdam": "Netherlands",
  "Europe/Brussels": "Belgium",
  "Europe/Zurich": "Switzerland",
  "Europe/Rome": "Italy",
  "Europe/Vienna": "Austria",
  "Europe/Stockholm": "Sweden",
  "Europe/Oslo": "Norway",
  "Europe/Copenhagen": "Denmark",
  "Europe/Warsaw": "Poland",
  "Europe/Athens": "Greece",
  "America/New_York": "USA United States US East",
  "America/Chicago": "USA United States US Central Texas",
  "America/Denver": "USA United States US Mountain",
  "America/Phoenix": "USA United States Arizona",
  "America/Los_Angeles": "USA United States US West California",
  "America/Anchorage": "USA United States Alaska",
  "Pacific/Honolulu": "USA United States Hawaii",
  "America/Toronto": "Canada East Ontario",
  "America/Vancouver": "Canada West British Columbia",
  "America/Mexico_City": "Mexico",
  "America/Sao_Paulo": "Brazil",
  "Australia/Sydney": "Australia",
  "Australia/Melbourne": "Australia",
  "Australia/Brisbane": "Australia",
  "Australia/Perth": "Australia",
  "Pacific/Auckland": "New Zealand",
};

/** Old names some runtimes still list (Chrome and Node list Asia/Calcutta, not Asia/Kolkata). */
const MODERN: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
};

export function zoneName(zone: string): string {
  return zone.replace(/_/g, " ");
}

/** "Lisbon", "Los Angeles": the city part, as on the timetable's "Their time" line. */
export function zonePlace(zone: string): string {
  return zoneName(zone.split("/").at(-1) ?? zone);
}

function optionFor(zone: string, now: Date): Option {
  const offset =
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  return { value: zone, label: zoneName(zone), hint: [offset, COUNTRY[zone]].filter(Boolean).join(" · ") };
}

/** Built once per page: ~420 formatters is a noticeable pause to repeat on every keystroke. */
let every: Option[] | null = null;

/**
 * Every zone the runtime knows, the common ones first, each with its UTC
 * offset and country as the searchable hint. `keep` is merged in so a zone
 * already chosen is always an option even where the runtime's list differs.
 *
 * The menu is only drawn in the browser, so a server/browser difference in
 * the list never reaches hydration.
 */
export function zoneOptions(keep: Array<string | null | undefined>): Option[] {
  const now = new Date();
  if (!every) {
    const listed = (Intl as { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf?.("timeZone") ?? [];
    const rest = listed
      .map((zone) => {
        const modern = MODERN[zone];
        return modern && isValidTimeZone(modern) ? modern : zone;
      })
      .sort();
    every = [...new Set([...FIRST.filter(isValidTimeZone), ...rest])].map((zone) => optionFor(zone, now));
  }
  const known = new Set(every.map((option) => option.value));
  const extra = [...new Set(keep)].filter((zone): zone is string => Boolean(zone && !known.has(zone) && isValidTimeZone(zone)));
  return extra.length > 0 ? [...extra.map((zone) => optionFor(zone, now)), ...every] : every;
}
