"use client";

import { useMemo, useTransition } from "react";
import { useRouter } from "next/navigation";

import { SearchSelect, type Option } from "@/components/ui/search-select";

/**
 * "Pay in" — the searchable currency picker on the plan checkout.
 *
 * ## Why a dropdown and not the row of pills it replaces
 *
 * The pills showed twelve currencies and wrapped onto two lines. Twelve is
 * both too many to scan and far too few to be useful: 165 currencies have a
 * stored rate, and a parent in Oslo or Lagos was simply not catered for —
 * which is the one thing a currency picker exists to avoid.
 *
 * The same `SearchSelect` the open-amount form uses solves both at once. One
 * control, type to filter, and every currency we can honestly quote.
 *
 * ## Why it navigates instead of converting
 *
 * The conversion has to happen on the SERVER, from a stored rate, because the
 * figure shown is the figure charged. Converting in the browser would mean
 * the price on screen and the price at the gateway are computed in two
 * different places — which is exactly how a cross-border checkout ends up
 * taking a different amount from the one the customer agreed to.
 *
 * So this writes `?cur=` and lets the server re-render. `useTransition` keeps
 * the old price on screen and dims it while that happens, rather than
 * flashing a skeleton over a number somebody is reading.
 */
export function CurrencyChooser({
  value,
  currencies,
  hrefBase,
}: {
  /** The currency currently being shown. */
  value: string;
  /** Every currency we hold a rate for. Offering one we cannot quote is a dead end. */
  currencies: readonly string[];
  /** `/payment/?tutor=X&plan=Y` — `&cur=` is appended. */
  hrefBase: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const options = useMemo<Option[]>(() => {
    /**
     * `Intl.DisplayNames` turns "AED" into "United Arab Emirates Dirham".
     *
     * Built once and guarded: it throws a RangeError on a code it does not
     * know, and one unrecognised currency must not take the checkout down.
     * The bare code is a perfectly usable fallback label.
     */
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames(["en"], { type: "currency" });
    } catch {
      names = null;
    }

    return currencies.map((code) => {
      let label = code;
      try {
        const full = names?.of(code);
        if (full && full !== code) label = `${code} - ${full}`;
      } catch {
        // Keep the code.
      }
      return { value: code, label };
    });
  }, [currencies]);

  return (
    <div className={pending ? "opacity-60 transition-opacity" : "transition-opacity"}>
      <SearchSelect
        name="cur"
        label="Pay in"
        value={value}
        onChange={(next) => {
          if (next === value) return;
          start(() => {
            router.push(`${hrefBase}&cur=${encodeURIComponent(next)}`, { scroll: false });
          });
        }}
        options={options}
        searchPlaceholder="Search currency"
      />
    </div>
  );
}
