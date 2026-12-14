"use client";

import { useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ArrowRight, Calendar, CheckCircle, Clock, GraduationCap, MousePointer2, Star, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BookDemoModal } from "@/components/booking/BookDemoModal";
import type { Tutor } from "@/lib/tutor-data";
import { getCurrentInternalPath, getStoredReturnTo, rememberReturnTo } from "@/lib/return-to";

interface ComparisonViewProps {
  tutors: Tutor[];
}

type CompareRow = {
  label: string;
  icon: typeof CheckCircle;
  getValue: (tutor: Tutor) => string | number | undefined;
};

const rows: CompareRow[] = [
  { label: "Expertise", icon: CheckCircle, getValue: (tutor) => tutor.subject },
  // Education is stored one qualification per line; newlines would collapse into
  // a run-on sentence in this table, so separate the entries explicitly.
  {
    label: "Education",
    icon: GraduationCap,
    getValue: (tutor) =>
      (tutor.education ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" · "),
  },
  { label: "Experience", icon: Clock, getValue: (tutor) => tutor.experience },
  // A typed rating with no published reviews behind it read "4 from 0 reviews"; show it only with reviews.
  {
    label: "Parent feedback",
    icon: Star,
    getValue: (tutor) =>
      tutor.rating > 0 && tutor.reviews > 0
        ? `${formatRating(tutor.rating)} from ${tutor.reviews} ${tutor.reviews === 1 ? "review" : "reviews"}`
        : "New on IB Gram",
  },
  { label: "Success", icon: Trophy, getValue: (tutor) => tutor.successRate },
  { label: "Response", icon: MousePointer2, getValue: (tutor) => tutor.responseTime },
  { label: "Availability", icon: Calendar, getValue: (tutor) => tutor.availability },
  { label: "Hourly rate", icon: Clock, getValue: (tutor) => tutor.rate },
];

export function ComparisonView({ tutors }: ComparisonViewProps) {
  const router = useRouter();
  const [trialTutor, setTrialTutor] = useState<Tutor | null>(null);
  const comparedTutors = tutors.slice(0, 2);

  const handleBack = () => {
    router.push(getStoredReturnTo("tutor-compare", ["/tutor-compare"]) ?? "/tutors");
  };

  const handleProfileOpen = (tutorId: Tutor["id"]) => {
    rememberReturnTo("tutor-profile", getCurrentInternalPath(), ["/tutor-profile"]);
    router.push(`/tutor-profile/${tutorId}`);
  };

  if (comparedTutors.length < 2) {
    return (
      <div className="mx-auto flex min-h-[52vh] max-w-lg flex-col items-center justify-center px-4 text-center">
        <div className="mb-5 grid size-16 place-items-center rounded-2xl border border-border bg-card">
          <CheckCircle className="size-7 text-muted-foreground" />
        </div>
        <h3 className="text-2xl font-black tracking-tight">Select two tutors</h3>
        <p className="mt-2 text-sm font-medium leading-6 text-muted-foreground">
          Choose two tutor profiles to compare subject fit, availability and teaching style.
        </p>
        <Button onClick={handleBack} className="mt-7 h-11 rounded-xl px-6 font-bold">
          Back to tutors
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl">
      {/* Who is being compared */}
      <section className="no-accent-cycle relative grid grid-cols-2 gap-3 md:gap-5">
        <TutorSummary tutor={comparedTutors[0]} />
        <TutorSummary tutor={comparedTutors[1]} />
        <span
          aria-hidden
          className="absolute left-1/2 top-1/2 grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-background font-mono text-[11px] font-bold uppercase text-muted-foreground shadow-[0_4px_12px_-4px_rgba(11,21,48,0.2)] md:size-12 md:text-xs"
        >
          vs
        </span>
      </section>

      {/* Side-by-side facts */}
      <section className="mt-6 overflow-hidden rounded-[1.25rem] border border-border bg-card shadow-[0_1px_2px_rgba(11,21,48,0.04)]">
        <div className="hidden border-b border-border bg-muted/40 md:grid md:grid-cols-[200px_1fr_1fr] md:gap-6 md:px-6 md:py-3">
          <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Compare</span>
          {comparedTutors.map((tutor) => (
            <span key={tutor.id} className="truncate text-sm font-bold text-foreground">{tutor.name}</span>
          ))}
        </div>
        {rows.map((row) => (
          <CompareRowItem key={row.label} row={row} tutors={comparedTutors} />
        ))}
      </section>

      {/* Book */}
      <section className="mt-8">
        <h3 className="text-2xl font-bold tracking-[-0.02em] md:text-[1.75rem]">Choose a trial</h3>
        <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
          Book a free trial with the tutor you want to test first. The request will include the selected tutor name.
        </p>

        <div className="no-accent-cycle mt-5 grid gap-4 md:grid-cols-2">
          {comparedTutors.map((tutor) => (
            <TrialCard
              key={tutor.id}
              tutor={tutor}
              onTrial={() => setTrialTutor(tutor)}
              onProfile={() => handleProfileOpen(tutor.id)}
            />
          ))}
        </div>
      </section>

      <BookDemoModal
        open={trialTutor !== null}
        onClose={() => setTrialTutor(null)}
        tutorName={trialTutor?.name}
        defaultSubject={trialTutor?.subject}
        defaultBoard={trialTutor ? getDefaultBoard(trialTutor) : undefined}
      />
    </div>
  );
}

function TutorSummary({ tutor }: { tutor: Tutor }) {
  return (
    <article className="flex min-w-0 flex-col items-center rounded-[1.25rem] border border-border bg-card px-3 py-5 text-center shadow-[0_1px_2px_rgba(11,21,48,0.04)] md:px-6 md:py-7">
      <TutorAvatar tutor={tutor} />
      <h2 className="mt-3 line-clamp-2 max-w-full text-base font-bold leading-tight tracking-[-0.01em] text-foreground [overflow-wrap:anywhere] md:mt-4 md:text-2xl">
        {tutor.name}
      </h2>
      {tutor.grade || tutor.curriculum ? (
        <p className="mt-2 max-w-full truncate rounded-full bg-accent px-2.5 py-0.5 text-[11px] font-semibold text-primary md:text-xs">
          {tutor.grade || tutor.curriculum}
        </p>
      ) : null}
      <p className="mt-2 line-clamp-2 max-w-full text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere] md:text-sm">
        {tutor.subject}
      </p>
    </article>
  );
}

function TutorAvatar({ tutor }: { tutor: Tutor }) {
  const [failed, setFailed] = useState(false);
  const initial = tutor.name.trim().charAt(0).toUpperCase() || "T";

  return (
    <div className="relative size-16 shrink-0 overflow-hidden rounded-2xl border border-border bg-muted md:size-24">
      {tutor.image && !failed ? (
        <Image
          src={tutor.image}
          alt={tutor.name}
          fill
          sizes="96px"
          className="object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="grid h-full w-full place-items-center bg-accent text-2xl font-bold text-primary">
          {initial}
        </div>
      )}
    </div>
  );
}

function CompareRowItem({ row, tutors }: { row: CompareRow; tutors: Tutor[] }) {
  return (
    <div className="border-b border-border/70 px-4 py-4 last:border-b-0 md:grid md:grid-cols-[200px_1fr_1fr] md:items-baseline md:gap-6 md:px-6">
      <div className="mb-2.5 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground md:mb-0">
        <row.icon className="size-3.5 shrink-0 text-primary" />
        <span>{row.label}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:contents">
        {tutors.map((tutor) => (
          <div key={tutor.id} className="min-w-0 rounded-xl bg-muted/50 px-3 py-2.5 text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere] md:rounded-none md:bg-transparent md:p-0 md:text-[15px]">
            <span className="mb-1 block truncate text-[11px] font-medium text-muted-foreground md:hidden">
              {shortName(tutor.name)}
            </span>
            {cleanValue(row.getValue(tutor))}
          </div>
        ))}
      </div>
    </div>
  );
}

function TrialCard({
  tutor,
  onTrial,
  onProfile,
}: {
  tutor: Tutor;
  onTrial: () => void;
  onProfile: () => void;
}) {
  return (
    <article className="flex flex-col rounded-[1.25rem] border border-border bg-card p-5 shadow-[0_1px_2px_rgba(11,21,48,0.04)] md:p-6">
      <h4 className="text-lg font-bold leading-tight tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]">{tutor.name}</h4>
      <p className="mt-1 text-sm font-medium text-muted-foreground [overflow-wrap:anywhere]">
        {[tutor.subject, tutor.grade].filter(Boolean).join(" · ")}
      </p>
      {tutor.availability ? (
        <p className="mt-3 flex items-start gap-2 text-[13px] font-medium text-foreground/75">
          <Calendar className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span className="[overflow-wrap:anywhere]">{tutor.availability}</span>
        </p>
      ) : null}

      {tutor.methodology ? (
        <p className="mt-4 line-clamp-4 text-sm leading-relaxed text-muted-foreground">{tutor.methodology}</p>
      ) : null}

      <div className="mt-auto grid grid-cols-[1fr_auto] gap-2 pt-5">
        <button
          type="button"
          onClick={onTrial}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground shadow-[0_8px_20px_-10px_rgba(28,71,168,0.6)] transition-all hover:-translate-y-px hover:bg-primary/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          Book trial <ArrowRight className="size-4" />
        </button>
        <button
          type="button"
          onClick={onProfile}
          className="inline-flex h-11 items-center justify-center rounded-xl border border-border bg-card px-4 text-sm font-bold text-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          View profile
        </button>
      </div>
    </article>
  );
}

function cleanValue(value: string | number | undefined) {
  if (value === undefined || value === null || value === "") return "-";
  return value;
}

function shortName(name: string) {
  return name.trim().split(/\s+/)[0] || name;
}

function formatRating(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function getDefaultBoard(tutor: Tutor) {
  if (tutor.curriculum === "IB") {
    const grade = tutor.grade.toLowerCase();
    if (grade.includes("pyp")) return "IB (PYP)";
    if (grade.includes("myp")) return "IB (MYP)";
    if (grade.includes("cp")) return "IB (CP)";
    return "IB (DP)";
  }
  if (tutor.curriculum === "IGCSE") return "Cambridge IGCSE";
  return "";
}
