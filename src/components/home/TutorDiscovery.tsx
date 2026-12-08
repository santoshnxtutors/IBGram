"use client";

import { motion, AnimatePresence } from "framer-motion";
import { X, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import type { Tutor } from "@/lib/tutor-data";
import { TutorCard } from "@/components/tutors/TutorCard";
import { rememberReturnTo } from "@/lib/return-to";
import { buildTutorComparePath } from "@/lib/tutor-compare-url";
import { TutorQuickView } from "@/components/tutors/TutorQuickView";

type AnyTutorId = string | number;
const sameId = (a: AnyTutorId | null | undefined, b: AnyTutorId | null | undefined) =>
  a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

type TutorDiscoveryProps = {
  tutors?: Tutor[];
  /** Overrides the section heading. Country/city pages pass a single-colour, location-specific heading. */
  heading?: string;
  /** Overrides the paragraph under the heading. */
  intro?: string;
  /** Overrides the "Explore IB tutor options" link text. */
  linkLabel?: string;
};

export function TutorDiscovery({ tutors, heading, intro, linkLabel }: TutorDiscoveryProps = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const currentPath = pathname;
  const [selectedTutor, setSelectedTutor] = useState<Tutor | null>(null);
  const [compareIds, setCompareIds] = useState<AnyTutorId[]>([]);
  const portalTarget = typeof document !== "undefined" ? document.body : null;
  const sourceTutors = tutors ?? [];
  const visibleTutors = sourceTutors.slice(0, 3);

  const toggleCompare = (id: AnyTutorId) => {
    setCompareIds(prev => {
      if (prev.some((item) => sameId(item, id))) return prev.filter((item) => !sameId(item, id));
      if (prev.length < 2) return [...prev, id];
      return [prev[1], id]; // replace oldest
    });
  };

  const handleCompareRedirect = () => {
    if (compareIds.length === 2) {
      rememberReturnTo("tutor-compare", currentPath);
      router.push(buildTutorComparePath(compareIds));
    }
  };

  // Nothing to show (empty DB / query failure): skip the section rather than
  // leaving a heading over an empty grid.
  if (visibleTutors.length === 0) return null;

  return (
    <section className="py-12 md:py-16 relative overflow-hidden">
      <div className="container mx-auto px-4 md:px-6">
        <div className="mb-8">
          <h2 className={`text-3xl md:text-4xl xl:text-[2.35rem] font-bold tracking-tight mb-4 text-foreground${heading ? "" : " xl:whitespace-nowrap"}`}>
            {heading ?? "IB and IGCSE tutors matched by subject, level and learning need"}
          </h2>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <p className="text-lg text-muted-foreground max-w-4xl">
              {intro ??
                "Browse a sample of verified IB and IGCSE tutors for PYP, MYP, DP and IGCSE subjects. Matching considers syllabus fit, HL or SL level, preferred tutoring mode, schedule and the kind of support the student needs."}
            </p>
            <Link
              href="/tutors"
              className="shrink-0 flex items-center text-sm font-bold text-primary hover:text-primary/80 transition-colors group"
            >
              {linkLabel ?? "Explore IB tutor options"} <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-1" />
            </Link>
          </div>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
          {visibleTutors.map((tutor) => (
            <TutorCard
              key={tutor.id}
              tutor={tutor}
              selectedForCompare={compareIds.some((id) => sameId(id, tutor.id))}
              onCompareToggle={toggleCompare}
              onOpen={(tutor) => setSelectedTutor(tutor as Tutor)}
            />
          ))}
        </div>
      </div>
      {portalTarget
        ? createPortal(
            <AnimatePresence>
              {compareIds.length > 0 && !selectedTutor && (
                <motion.div
                  initial={{ opacity: 0, y: 50, scale: 0.9 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 50, scale: 0.9 }}
                  className="glassmorphism-heavy fixed bottom-6 left-1/2 z-[120] flex w-fit max-w-[90vw] -translate-x-1/2 items-center justify-between gap-6 overflow-hidden rounded-[2rem] border border-border p-2 pl-8 shadow-[0_12px_40px_rgba(19,37,74,0.16)]"
                >
                  <div className="flex items-center gap-3 text-sm font-bold">
                    <div className="flex -space-x-3">
                      {compareIds.map((id, i) => {
                        const t = sourceTutors.find(t => sameId(t.id, id));
                        return t ? (
                          <div key={i} className="relative size-8 overflow-hidden rounded-full border-2 border-background shadow-sm">
                            <Image src={t.image} alt={t.name} fill sizes="32px" className="object-cover" />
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
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCompareRedirect();
                    }}
                    className={`h-12 rounded-[1.5rem] px-6 font-bold shadow-lg transition-all ${compareIds.length === 2 ? "shimmer-btn bg-primary text-primary-foreground hover:scale-105 hover:shadow-primary/20" : "border border-border bg-muted text-muted-foreground"}`}
                  >
                    Compare
                  </Button>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setCompareIds([]);
                    }}
                    className="mr-2 p-2 text-muted-foreground transition-colors hover:text-foreground"
                    type="button"
                  >
                    <X className="size-4" />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>,
            portalTarget,
          )
        : null}

      {/* Expanded View */}
      <TutorQuickView tutor={selectedTutor} onClose={() => setSelectedTutor(null)} />
    </section>
  );
}
