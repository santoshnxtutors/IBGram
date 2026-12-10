"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, X } from "lucide-react";
import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { TutorCard } from "@/components/tutors/TutorCard";
import type { Tutor } from "@/lib/tutor-data";
import { rememberReturnTo } from "@/lib/return-to";
import { buildTutorComparePath } from "@/lib/tutor-compare-url";
import { TutorQuickView } from "@/components/tutors/TutorQuickView";
import { formatCourseSubject } from "./course-tutor-data";

type AnyTutorId = string | number;
const sameId = (a: AnyTutorId | null | undefined, b: AnyTutorId | null | undefined) =>
  a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

interface CourseTutorSectionProps {
  curriculum: string;
  subjectSlug: string;
  tutors?: Tutor[];
}

export function CourseTutorSection({ curriculum, subjectSlug, tutors }: CourseTutorSectionProps) {
  const router = useRouter();
  const pathname = usePathname();
  const currentPath = pathname;
  const subjectTitle = formatCourseSubject(subjectSlug);
  const courseTutors = tutors ?? [];
  const [selectedId, setSelectedId] = useState<AnyTutorId | null>(null);
  const [compareIds, setCompareIds] = useState<AnyTutorId[]>([]);

  const activeTutor = courseTutors.find((tutor) => sameId(tutor.id, selectedId)) ?? null;

  const toggleCompare = (id: AnyTutorId) => {
    setCompareIds((prev) => {
      if (prev.some((entry) => sameId(entry, id))) return prev.filter((entry) => !sameId(entry, id));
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

  if (courseTutors.length === 0) return null;

  return (
    <section className="relative overflow-hidden border-t border-border/50 bg-background py-16">
      <div className="container mx-auto px-4 md:px-6">
        <div className="mb-12 flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <h2 className="mb-4 text-3xl font-bold tracking-tight text-foreground md:text-5xl">
              Subject-aware <span className="text-primary">{subjectTitle}</span> Tutors
            </h2>
            <p className="text-lg text-muted-foreground">
              {/* The PYP has no examinations, so its page cannot promise exam support. */}
              Learn with verified tutors matched for {curriculum.toUpperCase()} {subjectTitle}, with strong{" "}
              {subjectTitle === "PYP" ? "classroom" : "exam"} support, fast feedback, and structured preparation.
            </p>
          </div>
          <Link
            href="/tutors"
            className="group flex shrink-0 items-center text-sm font-bold text-primary transition-colors hover:text-primary/80"
          >
            View All Tutors <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-1" />
          </Link>
        </div>

        <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
          {courseTutors.map((tutor) => (
            <TutorCard
              key={tutor.id}
              tutor={tutor}
              selectedForCompare={compareIds.some((id) => sameId(id, tutor.id))}
              onCompareToggle={toggleCompare}
              onOpen={(tutor) => setSelectedId(tutor.id)}
              layoutNamespace={`${curriculum}-${subjectSlug}`}
            />
          ))}
        </div>
      </div>
      <AnimatePresence>
        {compareIds.length > 0 && !selectedId && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className="glassmorphism-heavy fixed bottom-6 left-1/2 z-50 flex w-fit max-w-[90vw] -translate-x-1/2 items-center justify-between gap-6 overflow-hidden rounded-[2rem] border border-border p-2 pl-8 shadow-[0_12px_40px_rgba(19,37,74,0.16)]"
          >
            <div className="flex items-center gap-3 text-sm font-bold">
              <div className="flex -space-x-3">
                {compareIds.map((id, index) => {
                  const tutor = courseTutors.find((entry) => sameId(entry.id, id));
                  return tutor ? (
                    <div
                      key={`${id}-${index}`}
                      className="relative flex size-8 items-center justify-center overflow-hidden rounded-full border-2 border-background bg-muted shadow-sm"
                    >
                      {tutor.image ? (
                        <Image src={tutor.image} alt={tutor.name} fill sizes="32px" className="object-cover" />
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
              className={`h-12 rounded-[1.5rem] px-6 font-bold transition-all ${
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
              type="button"
            >
              <X className="size-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <TutorQuickView tutor={activeTutor} onClose={() => setSelectedId(null)} />
    </section>
  );
}

