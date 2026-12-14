"use client";

import { useEffect, useState } from "react";
import { DIAL_CODES } from "@/lib/payment-options";

/** Old builds saved a country name instead of its code. */
export const LEGACY_COUNTRY_KEYS: Record<string, string> = { india: "in", china: "cn", usa: "us", australia: "au", uae: "ae", singapore: "sg", uk: "gb" };

/** The visitor's country as the site's location picker saved it (auto-detected or chosen), e.g. "IN"; null if unknown. */
export function readDetectedCountry(): string | null {
  const raw = (localStorage.getItem("ibgram_country") ?? "").trim().toLowerCase();
  const code = (LEGACY_COUNTRY_KEYS[raw] ?? raw).toUpperCase();
  return code in DIAL_CODES ? code : null;
}

/** Re-reads when detection finishes or the visitor picks a location (the header fires `ibgram_location_updated`). */
export function useDetectedCountry(): string | null {
  const [country, setCountry] = useState<string | null>(null);
  useEffect(() => {
    const load = () => setCountry(readDetectedCountry());
    load();
    window.addEventListener("ibgram_location_updated", load);
    return () => window.removeEventListener("ibgram_location_updated", load);
  }, []);
  return country;
}
