"use client";

import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  Search,
  SlidersHorizontal,
  ArrowRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState, useMemo } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Tutor } from "@/lib/tutor-data";
import { COUNTRIES, coversAllCountries, getCountryByCode } from "@/lib/countries";
import { TutorCard } from "@/components/tutors/TutorCard";
import { rememberReturnTo } from "@/lib/return-to";
import { buildTutorComparePath } from "@/lib/tutor-compare-url";
import { TutorQuickView } from "@/components/tutors/TutorQuickView";
import { rateInUsd } from "@/lib/rate-in-usd";

type AnyTutorId = string | number;
const sameId = (a: AnyTutorId | null | undefined, b: AnyTutorId | null | undefined) =>
  a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

const INITIAL_VISIBLE_TUTORS = 20;

/**
 * What the directory reads: the card, the search box, the quick view and the
 * demo modal. The whole Tutor (about, FAQs, qualifications, every location row)
 * is ~7 KB a tutor, and all of it went to the browser: 863 KB of RSC payload.
 */
export type DirectoryTutor = Pick<
  Tutor,
  | "id"
  | "slug"
  | "name"
  | "subject"
  | "grade"
  | "rating"
  | "reviews"
  | "experience"
  | "bio"
  | "rate"
  | "image"
  | "tags"
  | "accent"
  | "curriculum"
  | "curriculums"
  | "subjectLevels"
  | "primaryCity"
  | "availableCities"
  | "availableAreas"
  | "homeTutoringAvailable"
  | "onlineTutoringAvailable"
  | "hybridTutoringAvailable"
  | "displayModes"
  | "countriesCovered"
>;

export { rateInUsd };

export default function TutorsClient({
  tutors,
  usdPerInr = null,
}: { tutors?: DirectoryTutor[]; usdPerInr?: number | null } = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const currentPath = pathname;
  // DB-first when the server page passed DB rows. An empty array is intentional:
  // it means the DB is reachable and no public tutors are currently published.
  const sourceTutors: DirectoryTutor[] = tutors ?? [];
  const [selectedId, setSelectedId] = useState<AnyTutorId | null>(null);
  const [queryText, setQueryText] = useState("");
  const [filteredTutors, setFilteredTutors] = useState<DirectoryTutor[]>(sourceTutors);
  const [compareIds, setCompareIds] = useState<AnyTutorId[]>([]);
  const [visibleTutorCount, setVisibleTutorCount] = useState(INITIAL_VISIBLE_TUTORS);
  /**
   * One lowercase haystack per tutor for the free-text box: name, subject, the places
   * they actually teach, and the countries they cover. Countries are stored as ISO
   * codes, so they are resolved to names here - nobody searches for "ae".
   *
   * Deliberately NOT indexed: `countryName`, which the DB mapper hardcodes to "India"
   * for every tutor (so searching India would return the London and Lagos ones too),
   * and `stateName`, which it hardcodes to "". Indexing either returns results that
   * are wrong rather than merely incomplete.
   */
  const searchIndex = useMemo(() => {
    const index = new Map<string, string>();
    for (const tutor of tutors ?? []) {
      const codes = tutor.countriesCovered ?? [];
      const countryNames = coversAllCountries(codes)
        ? COUNTRIES.map((country) => country.name)
        : codes.map((code) => getCountryByCode(code)?.name ?? code);
      index.set(
        String(tutor.id),
        [
          tutor.name,
          tutor.subject,
          tutor.grade,
          tutor.primaryCity,
          ...(tutor.availableCities ?? []),
          ...(tutor.availableAreas ?? []),
          ...countryNames,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase(),
      );
    }
    return index;
  }, [tutors]);

  const displayTutors = queryText.trim() ? filteredTutors : sourceTutors;
  const visibleTutors = displayTutors.slice(0, visibleTutorCount);

  const toggleCompare = (id: AnyTutorId) => {
    setCompareIds((prev) => {
      if (prev.some((item) => sameId(item, id))) return prev.filter((item) => !sameId(item, id));
      if (prev.length < 2) return [...prev, id];
      return [prev[1], id];
    });
  };

  const handleCompareRedirect = () => {
    if (compareIds.length === 2) {
      rememberReturnTo("tutor-compare", currentPath);
      router.push(buildTutorComparePath(compareIds));
    }
  };

  const handleSearch = (text = queryText) => {
    let result = sourceTutors;

    // Every word has to match somewhere, so "gurgaon physics" narrows instead of widening.
    const tokens = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length) {
      result = result.filter((tutor) => {
        const haystack = searchIndex.get(String(tutor.id)) ?? "";
        return tokens.every((token) => haystack.includes(token));
      });
    }

    setFilteredTutors(result);
    setVisibleTutorCount(INITIAL_VISIBLE_TUTORS);
  };

  return (
    <div className="min-h-screen bg-background pt-8 pb-16 space-y-10">
      <section className="mk-container">
        {/* The page-level <h1> lives in page.tsx; this is the search panel's own
            label, so the route keeps exactly one H1. */}
        <div className="mb-5 max-w-3xl">
          <h2 className="text-xl font-bold tracking-tight text-foreground md:text-2xl">
            Search the tutor directory
          </h2>
          <p className="mt-1.5 text-base leading-relaxed text-muted-foreground">
            Search by tutor name, city, country or subject.
          </p>
        </div>

        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          className="relative z-20 flex w-full max-w-3xl flex-row items-center gap-2 rounded-full border border-border bg-card p-1.5 pl-2 shadow-[0_10px_30px_-12px_rgba(19,37,74,0.18)] transition-shadow focus-within:border-primary/40 focus-within:shadow-[0_0_0_4px_rgba(28,71,168,0.10),0_10px_30px_-12px_rgba(19,37,74,0.18)]"
        >
          <div className="relative flex h-12 min-w-0 flex-1 items-center lg:h-14">
            <label className="flex h-full w-full items-center">
              <span className="sr-only">Search by tutor name, city, country or subject</span>
              <input
                type="search"
                value={queryText}
                onChange={(event) => {
                  setQueryText(event.target.value);
                  handleSearch(event.target.value);
                }}
                placeholder="Search by tutor name, city, country or subject"
                className="h-full w-full rounded-full border-none bg-transparent px-4 text-sm font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground focus:ring-0 md:px-5 md:text-base"
              />
            </label>
          </div>

          <button
            onClick={() => handleSearch()}
            aria-label="Search tutors"
            className="group flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm shadow-primary/30 transition-colors hover:bg-primary/90 lg:size-12"
          >
            <Search className="size-5" strokeWidth={2.5} />
          </button>
        </motion.div>
      </section>

      <section className="mk-container">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
          <h2 className="flex items-center gap-2.5 text-xl font-bold tracking-tight text-foreground md:text-2xl">
            <SlidersHorizontal className="size-5 text-primary" />
            {displayTutors.length} {displayTutors.length === 1 ? "tutor" : "tutors"} found
          </h2>
          {displayTutors.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Showing {Math.min(visibleTutorCount, displayTutors.length)} of {displayTutors.length}
            </p>
          ) : null}
        </div>

        {displayTutors.length === 0 && (
          <div className="mb-10 rounded-2xl border border-border/50 bg-card/40 p-8 text-center">
            <p className="text-base font-bold text-foreground">No tutors match that search.</p>
            <p className="mx-auto mt-2 max-w-xl text-sm font-medium leading-6 text-muted-foreground">
              Online lessons run in any country, so try the country or a nearby city instead of an exact area,
              or clear the search to see every verified tutor.
            </p>
            <button
              type="button"
              onClick={() => {
                setQueryText("");
                handleSearch("");
              }}
              className="mt-5 inline-flex h-11 items-center justify-center rounded-xl border border-border bg-background px-6 text-sm font-black text-foreground transition hover:bg-muted"
            >
              Clear search
            </button>
          </div>
        )}

        <motion.div layout className="no-accent-cycle grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 lg:gap-6">
          <AnimatePresence mode="popLayout">
            {visibleTutors.map((tutor) => (
              <motion.div
                key={tutor.id}
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                className="min-w-0"
              >
                <TutorCard
                  tutor={tutor}
                  selectedForCompare={compareIds.some((item) => sameId(item, tutor.id))}
                  onCompareToggle={toggleCompare}
                  onOpen={(tutor) => setSelectedId(tutor.id)}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        </motion.div>

        {displayTutors.length > visibleTutorCount && (
          <div className="mt-10 flex justify-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setVisibleTutorCount((previous) => Math.min(previous + INITIAL_VISIBLE_TUTORS, displayTutors.length));
              }}
              className="group inline-flex h-12 items-center rounded-full border border-primary/25 bg-card px-7 text-sm font-semibold text-primary shadow-sm transition-colors hover:border-primary/50 hover:bg-accent"
            >
              Show {Math.min(INITIAL_VISIBLE_TUTORS, displayTutors.length - visibleTutorCount)} more tutors <ArrowRight className="ml-2 size-4 transition-transform group-hover:translate-x-1" />
            </button>
          </div>
        )}
      </section>

      <AnimatePresence>
        {compareIds.length > 0 && !selectedId && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className="glassmorphism-heavy fixed bottom-6 left-1/2 z-[110] flex w-fit max-w-[90vw] -translate-x-1/2 items-center justify-between gap-6 overflow-hidden rounded-[2rem] border border-border p-2 pl-8 shadow-[0_12px_40px_rgba(19,37,74,0.16)]"
          >
            <div className="flex items-center gap-3 text-sm font-bold">
              <div className="flex -space-x-3">
                {compareIds.map((id, index) => {
                  const tutor = sourceTutors.find((item) => sameId(item.id, id));
                  return tutor ? (
                    <div
                      key={index}
                      className="relative flex size-8 items-center justify-center overflow-hidden rounded-full border-2 border-background bg-muted shadow-sm"
                    >
                      {tutor.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={tutor.image} alt={tutor.name} className="absolute inset-0 size-full object-cover" />
                      ) : (
                        <span className="text-xs font-bold text-muted-foreground">{tutor.name.charAt(0)}</span>
                      )}
                    </div>
                  ) : null;
                })}
              </div>

              {compareIds.length === 1 ? (
                <span className="hidden text-muted-foreground sm:block">Select 1 more to compare</span>
              ) : (
                <span className="text-foreground">2 Tutors Selected</span>
              )}
            </div>

            <Button
              disabled={compareIds.length < 2}
              onClick={(event) => {
                event.stopPropagation();
                handleCompareRedirect();
              }}
              className={`h-12 rounded-[1.5rem] px-6 font-bold shadow-lg transition-all ${
                compareIds.length === 2
                  ? "shimmer-btn bg-primary text-primary-foreground hover:scale-105 hover:shadow-primary/20"
                  : "border border-border bg-muted text-muted-foreground"
              }`}
            >
              Compare
            </Button>

            <button
              onClick={(event) => {
                event.stopPropagation();
                setCompareIds([]);
              }}
              className="mr-2 p-2 text-muted-foreground transition-colors hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <TutorQuickView
        tutor={sourceTutors.find((tutor) => sameId(tutor.id, selectedId)) ?? null}
        onClose={() => setSelectedId(null)}
        usdPerInr={usdPerInr}
      />
    </div>
  );
}
