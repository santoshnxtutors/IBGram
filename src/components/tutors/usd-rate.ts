"use server";

import { convertPrice } from "@/lib/booking/currency-rates";

/** Display-only rate for the popup's "See in $" toggle. */
export async function getUsdPerInr(): Promise<number | null> {
  const per1000 = await convertPrice({ amount: "1000.00", from: "INR", to: "USD" });
  return per1000 ? Number(per1000.amount) / 1000 : null;
}
