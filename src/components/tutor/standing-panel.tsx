/**
 * Tutor dashboard — the standing panel (teacherplan.md §4.5).
 *
 * A tutor's livelihood depends on being chosen and today they cannot see why.
 * Four measures, each with its mark and one plain sentence that moves it.
 * Opaque ranking is how a marketplace loses its best suppliers.
 *
 * Quality uses the 7-segment IB band because tutor quality genuinely *is* the
 * console's band and the scored person should see the same instrument. The
 * rest are track meters: a 7-segment strip is a lossy way to show "92%".
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Section } from "./chrome";
import { BandStrip, TrackMeter } from "./marks";
import { Skeleton } from "./states";

export type StandingMeasure =
  | {
      id: string;
      kind: "band";
      label: string;
      /** 0–7. `null`/`undefined` is a tutor with nothing scored yet. */
      band?: number | null;
      /** What is shown beside the mark. Defaults to the band itself. */
      display?: ReactNode;
      /** The one sentence that moves it. */
      note?: ReactNode;
    }
  | {
      id: string;
      kind: "track";
      label: string;
      /** `null`/`undefined` is "not measured yet", and must not throw. */
      value?: number | null;
      max?: number;
      display?: ReactNode;
      tone?: "info" | "ok" | "warn" | "danger";
      note?: ReactNode;
    };

/** A tutor with no history has no measures; say so rather than scoring them 0. */
const NO_DATA = "Not enough yet to measure this.";

function Row({ measure, divided }: { measure: StandingMeasure; divided: boolean }) {
  // `Number.isFinite`, not `!= null`: a NaN that survived a division upstream
  // must read as "not measured", never as a score of its own.
  const raw = measure.kind === "band" ? measure.band : measure.value;
  const missing = !Number.isFinite(raw as number);
  const display =
    measure.display ??
    (missing ? "—" : measure.kind === "band" ? `Band ${Math.round(raw as number)}` : `${Math.round(raw as number)}%`);

  return (
    <li className={cn("px-4 py-3.5 md:px-5", divided && "border-t")} style={divided ? { borderColor: "var(--ac-line)" } : undefined}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium" style={{ color: "var(--ac-ink)" }}>
          {measure.label}
        </span>
        <span className="tu-fig shrink-0 font-semibold" style={{ color: missing ? "var(--ac-ink-3)" : "var(--ac-ink)" }}>
          {display}
        </span>
      </div>

      <div className="mt-2">
        {measure.kind === "band" ? (
          // BandStrip clamps a non-finite band to 0, so a missing one renders
          // as an empty strip rather than throwing or reading as a good score.
          <BandStrip band={measure.band ?? 0} label={measure.label} />
        ) : (
          <TrackMeter value={measure.value ?? 0} max={measure.max ?? 100} tone={measure.tone ?? "info"} />
        )}
      </div>

      <p className="mt-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        {measure.note ?? NO_DATA}
      </p>
    </li>
  );
}

/**
 * `measures` tolerates `null`, `undefined` and an empty array: this panel is
 * rendered for brand-new tutors who have none of this data yet.
 */
export function StandingPanel({
  measures,
  loading,
  label = "Your standing",
  action,
  className,
}: {
  measures?: StandingMeasure[] | null;
  loading?: boolean;
  label?: string;
  action?: ReactNode;
  className?: string;
}) {
  const rows = (measures ?? []).filter(Boolean);

  return (
    <Section label={label} action={action} className={className}>
      {loading ? (
        <Skeleton lines={4} height={62} label="Loading your standing" />
      ) : rows.length === 0 ? (
        <p className="tu-panel px-5 py-4" style={{ color: "var(--ac-ink-2)" }}>
          Your standing appears here after your first few classes. It is published, not secret — you will always see
          what moves it.
        </p>
      ) : (
        <ul className="tu-panel flex flex-col">
          {rows.map((measure, index) => (
            <Row key={measure.id} measure={measure} divided={index > 0} />
          ))}
        </ul>
      )}
    </Section>
  );
}
