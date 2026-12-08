"use client";

import { motion, AnimatePresence } from "framer-motion";
import { X, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { Tutor } from "@/lib/tutor-data";
import { TutorCard } from "@/components/tutors/TutorCard";
import { rememberReturnTo } from "@/lib/return-to";
import { buildTutorComparePath } from "@/lib/tutor-compare-url";
import { TutorQuickView } from "@/components/tutors/TutorQuickView";

type AnyTutorId = string | number;
const sameId = (a: AnyTutorId | null | undefined, b: AnyTutorId | null | undefined) =>
  a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

type IGCSETutorsProps = {
  tutors?: Tutor[];
};

export function IGCSETutors({ tutors }: IGCSETutorsProps = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const currentPath = pathname;
  const [selectedTutor, setSelectedTutor] = useState<Tutor | null>(null);
  const [compareIds, setCompareIds] = useState<AnyTutorId[]>([]);

  const sourceTutors = tutors ?? [];
  const igcseTutors = sourceTutors.filter(t => t.curriculum === "IGCSE" || t.curriculum === "Both");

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

  if (igcseTutors.length === 0) return null;

  return (
    <section className="py-12 relative overflow-hidden bg-background border-t border-border/50" id="igcse-tutors">
      <div className="container mx-auto px-4 md:px-6">
        <div className="flex flex-col md:flex-row justify-between items-end mb-12 gap-6">
          <div className="max-w-2xl">
            <h2 className="text-3xl md:text-5xl font-bold tracking-tight mb-4 text-foreground">
              Subject-aware IGCSE Tutors
            </h2>
            <p className="text-lg text-muted-foreground">
              Master the Cambridge and Pearson Edexcel syllabuses with tutors who have achieved exceptional results.
            </p>
          </div>
          <Link
            href="/tutors"
            className="shrink-0 flex items-center text-sm font-bold text-primary hover:text-primary/80 transition-colors group"
          >
            View All Tutors <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-1" />
          </Link>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
          {igcseTutors.slice(0, 3).map((tutor) => (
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
      {/* Floating Compare Action Bar */}
      <AnimatePresence>
        {compareIds.length > 0 && !selectedTutor && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-[2rem] glassmorphism-heavy border border-border shadow-[0_12px_40px_rgba(19,37,74,0.16)] p-2 pl-8 flex items-center justify-between gap-6 overflow-hidden max-w-[90vw] w-fit"
          >
            <div className="text-sm font-bold flex items-center gap-3">
              <div className="flex -space-x-3">
                {compareIds.map((id, i) => {
                  const t = sourceTutors.find(t => sameId(t.id, id));
                  return t ? (
                    <div key={i} className="size-8 rounded-full border-2 border-background overflow-hidden relative shadow-sm flex items-center justify-center bg-muted">
                      {t.image ? (
                        <Image src={t.image} alt={t.name} fill sizes="32px" className="object-cover" />
                      ) : (
                        <span className="text-xs font-bold text-muted-foreground">{t.name.charAt(0)}</span>
                      )}
                    </div>
                  ) : null;
                })}
              </div>

              {compareIds.length === 1 ? (
                <span className="text-muted-foreground hidden sm:block">Select 1 more to compare</span>
              ) : (
                <span className="text-foreground">2 Tutors Selected</span>
              )}
            </div>

            <Button
              disabled={compareIds.length < 2}
              onClick={(e) => { e.stopPropagation(); handleCompareRedirect(); }}
              className={`rounded-[1.5rem] px-6 h-12 shadow-lg transition-all font-bold ${compareIds.length === 2 ? 'bg-primary text-primary-foreground shimmer-btn hover:scale-105 hover:shadow-primary/20' : 'bg-muted text-muted-foreground border border-border'}`}
            >
              Compare
            </Button>

            <button
              onClick={(e) => { e.stopPropagation(); setCompareIds([]); }}
              className="mr-2 text-muted-foreground hover:text-foreground transition-colors p-2"
            >
              <X className="size-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Expanded View */}
      <TutorQuickView tutor={selectedTutor} onClose={() => setSelectedTutor(null)} />
    </section>
  );
}
