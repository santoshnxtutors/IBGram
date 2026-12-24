import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { Timestamp, TrackMeter, studentButton } from "@/components/student";
import { cn } from "@/lib/utils";
import type { LibraryEntry } from "@/lib/resources/library";
import { shelfTitle } from "@/lib/resources/offer";
import { kindLabelOf, type CatalogueItem } from "@/lib/resources/types";

/**
 * A resource as the front of an exam paper: a navy band with the paper's
 * code, the orange rule from the branded papers, then the title. Owned
 * papers carry the last score circled in the band, the way a teacher marks a
 * paper's cover. Unowned ones get a pale band, so "yours" reads at a glance.
 * No hooks: renders on the server and inside client trees alike.
 */

/** The course's shelf name ("IB Maths AA (SL + HL)") on its full choice, else the title before any colon. */
export const shortTitle = (item: CatalogueItem) => shelfTitle(item).split(":")[0];

export function paperFacts(item: CatalogueItem): string {
  const d = item.details;
  const bits: string[] = [];
  if (d.minutes) bits.push(d.minutes % 60 === 0 ? `${d.minutes / 60} h` : d.minutes > 60 ? `${Math.floor(d.minutes / 60)} h ${d.minutes % 60} min` : `${d.minutes} min`);
  if (d.marks) bits.push(`${d.marks} marks`);
  if (!d.marks && item.questionCount) bits.push(`${item.questionCount} questions`);
  return bits.join(" · ");
}

export function bandLine(item: CatalogueItem): string {
  return [item.programme, item.code ?? item.level].filter(Boolean).join(" · ");
}

export function until(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** A score circled in orange pen. The circle draws itself once, unless motion is reduced (resources.css). */
export function MarkCircle({ score, max, large = false }: { score: number; max: number; large?: boolean }) {
  return (
    <span
      role="img"
      aria-label={`Last score ${score} out of ${max}`}
      className={cn("rs-mark relative inline-grid shrink-0 -rotate-[4deg] place-items-center", large ? "px-5 py-2.5" : "px-3.5 py-1.5")}
    >
      <svg aria-hidden viewBox="0 0 100 50" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <path
          pathLength={300}
          d="M10 27C9 12 31 5 53 5c25 0 41 8 40 21-1 14-21 20-45 20C24 46 7 39 9 24"
          fill="none"
          stroke="var(--st-go)"
          strokeWidth={large ? 3 : 2.5}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        className={cn("relative whitespace-nowrap font-bold leading-none tabular-nums", large ? "text-[28px]" : "text-[17px]")}
        style={{ fontFamily: "var(--st-font-display)" }}
      >
        {score}
        <span className={cn("font-semibold opacity-75", large ? "text-[16px]" : "text-[12px]")}>/{max}</span>
      </span>
    </span>
  );
}

export function EndsSoon({ days }: { days: number }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold"
      style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
    >
      {days === 0 ? "Ends today" : `Ends in ${days} ${days === 1 ? "day" : "days"}`}
    </span>
  );
}

function Band({ item, owned, mark }: { item: CatalogueItem; owned: boolean; mark?: ReactNode }) {
  return (
    <>
      <span
        className="flex min-h-15 items-start justify-between gap-3 px-5 pt-4 pb-3"
        style={owned ? { background: "var(--st-hero)", color: "var(--st-hero-ink)" } : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
      >
        <span className="min-w-0 pt-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] opacity-80">
          {bandLine(item)}
        </span>
        {mark}
      </span>
      <span aria-hidden className="block h-0.75" style={{ background: owned ? "var(--st-go)" : "var(--ac-line-strong)" }} />
    </>
  );
}

/** An owned resource: score, sittings, access end. */
export function OwnedCover({ entry, className }: { entry: LibraryEntry; className?: string }) {
  const { item } = entry;
  const facts = paperFacts(item);
  return (
    <Link href={`/student/resources/${item.slug}/`} className={cn("st-card st-card-link flex h-full min-w-0 flex-col overflow-hidden", className)}>
      <Band item={item} owned mark={entry.lastScore ? <MarkCircle {...entry.lastScore} /> : undefined} />
      <span className="flex flex-1 min-w-0 flex-col gap-1.5 p-5">
        <span className="text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          {kindLabelOf(item)}
          {facts ? ` · ${facts}` : ""}
        </span>
        <span className="text-[18px] font-bold leading-snug" style={{ color: "var(--ac-navy-900)", fontFamily: "var(--st-font-display)" }}>
          {shortTitle(item)}
        </span>
        {entry.best !== null ? (
          <span className="mt-2 flex min-w-0 items-center gap-3">
            <TrackMeter value={entry.best} tone={entry.best >= 70 ? "ok" : "info"} className="min-w-0 flex-1" />
            <span className="shrink-0 text-xs font-bold tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
              Best {entry.best}%
            </span>
          </span>
        ) : null}
        <span className="text-sm" style={{ color: "var(--ac-ink-2)" }}>
          {entry.sittings
            ? `${entry.sittings} ${entry.sittings === 1 ? "sitting" : "sittings"}`
            : entry.last
              ? "Saved"
              : "Not started"}
          {entry.last ? (
            <>
              {" · "}
              <Timestamp value={entry.last} />
            </>
          ) : null}
        </span>
        <span className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-3">
          {entry.endsInDays !== null ? (
            <EndsSoon days={entry.endsInDays} />
          ) : (
            <span className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
              {entry.until ? `Access until ${until(entry.until)}` : "No end date"}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 text-sm font-bold" style={{ color: "var(--ac-navy-500)" }}>
            {entry.sittings || entry.last ? "Continue" : "Start"} <ArrowRight aria-hidden className="size-4" />
          </span>
        </span>
      </span>
    </Link>
  );
}

/** Not owned yet: what it is and what it costs. Opens the locked workspace with the Buy card. */
export function ShelfCover({ item, price, className }: { item: CatalogueItem; price?: ReactNode; className?: string }) {
  const facts = paperFacts(item);
  return (
    <Link href={`/student/resources/${item.slug}/`} className={cn("st-card st-card-link flex h-full min-w-0 flex-col overflow-hidden", className)}>
      <Band item={item} owned={false} />
      <span className="flex flex-1 min-w-0 flex-col gap-1.5 p-5">
        <span className="text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          {kindLabelOf(item)}
          {facts ? ` · ${facts}` : ""}
        </span>
        <span className="text-[18px] font-bold leading-snug" style={{ color: "var(--ac-ink)", fontFamily: "var(--st-font-display)" }}>
          {shortTitle(item)}
        </span>
        <span className="line-clamp-2 text-sm" style={{ color: "var(--ac-ink-2)" }}>
          {item.summary}
        </span>
        <span className="mt-auto flex items-center justify-between gap-3 pt-3">
          {price}
          <span className="inline-flex items-center gap-1.5 text-sm font-bold" style={{ color: "var(--ac-navy-500)" }}>
            See inside <ArrowRight aria-hidden className="size-4" />
          </span>
        </span>
      </span>
    </Link>
  );
}

/**
 * The Home block: up to three owned covers, or one line inviting a first
 * resource. Sideways on a phone, like Your tutors.
 */
export function HomeResources({ owned, starter }: { owned: LibraryEntry[]; starter: CatalogueItem | null }) {
  if (owned.length > 0) {
    return (
      <ul className="st-scroll-x -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 @3xl:mx-0 @3xl:grid @3xl:grid-cols-3 @3xl:overflow-visible @3xl:px-0">
        {owned.slice(0, 3).map((entry) => (
          <li key={entry.item.id} className="flex w-70 shrink-0 @3xl:w-auto">
            <OwnedCover entry={entry} className="w-full" />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="st-card flex min-w-0 flex-wrap items-center gap-4 overflow-hidden p-5 sm:p-6">
      <span aria-hidden className="hidden h-12 w-1 shrink-0 rounded-full sm:block" style={{ background: "var(--st-go)" }} />
      <p className="min-w-0 flex-1" style={{ color: "var(--ac-ink-2)" }}>
        <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
          Mock papers and practice tests that mark themselves.
        </span>{" "}
        {starter ? `Start with ${shortTitle(starter)} to find your gaps.` : "Every part comes with a worked solution."}
      </p>
      <Link
        href={starter ? `/student/resources/${starter.slug}/` : "/student/resources/"}
        {...studentButton("primary", "shrink-0")}
      >
        {starter ? "See inside" : "Browse resources"}
      </Link>
    </div>
  );
}
