/**
 * "₹1600/hr" → "≈ $19/hr" for display. Display only (labelled ≈): the exact
 * dollar price is worked out at checkout from the same stored rate.
 */
export function rateInUsd(rate: string, usdPerInr: number | null | undefined): string | null {
  if (!usdPerInr || !rate.trim().startsWith("₹")) return null;
  const match = rate.replace(/,/g, "").match(/₹\s*(\d+(?:\.\d+)?)(.*)$/);
  if (!match) return null;
  const dollars = Math.round(Number(match[1]) * usdPerInr);
  return Number.isFinite(dollars) && dollars > 0 ? `≈ $${dollars}${match[2] ?? ""}` : null;
}
