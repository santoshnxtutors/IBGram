import Link from "next/link";
import { ArrowRight } from "lucide-react";

import {
  EmptyInvite,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  SplitColumns,
  StandingPanel,
  StatusDot,
  tutorButton,
} from "@/components/tutor";
import {
  COMPLAINTS_INPUT,
  QUALITY_COMPONENTS,
  QUALITY_WEIGHTS,
  computeQualityScore,
  qualityInputLabel,
  type QualityInputKey,
} from "@/lib/tutors/quality-score";
import { QUALITY_COMPONENT_SOURCES } from "@/app/admin/_lib/quality";

import { loadDigest, loadStanding } from "../_lib/t5-data";
import { toStandingPanelMeasures } from "../_lib/t5-view";
import { rankSentence } from "../_lib/t5-view";

export const dynamic = "force-dynamic";

export default async function TutorStandingPage() {
  const [load, digest] = await Promise.all([loadStanding(), loadDigest()]);

  if (!load) {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Your standing" lede="How IB Gram measures you, and what moves each number." />
        <EmptyInvite
          title="Create your tutor profile first"
          action={
            <Link href="/tutor/profile" {...tutorButton("primary")}>
              Start my profile
            </Link>
          }
        >
          Standing is measured against your tutor profile and your classes, so that profile has to exist before there
          is anything to measure.
        </EmptyInvite>
      </div>
    );
  }

  const { standing, inputs, completenessGaps, rank } = load;
  const result = computeQualityScore(inputs);
  const missing = new Set<string>(result.missingInputs);

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Your standing"
        lede="Four measures, the sentence that moves each one, and every number they are built from. If you cannot check a score, you should not be asked to trust it."
      />

      {load.missing && <NotMigrated what="the quality and teaching tables" />}

      <SplitColumns
        work={
          <>
            <Section label="Where the band comes from">
              <Panel>
                <ul>
                  {[
                    ...QUALITY_COMPONENTS.map((key) => ({
                      key: key as QualityInputKey,
                      score: result.componentScores[key],
                      weight: QUALITY_WEIGHTS[key] as number | null,
                    })),
                    // Nothing in the schema records a complaint, so it is
                    // listed as an input with no score rather than quietly
                    // left out of the list the tutor is told is complete.
                    { key: COMPLAINTS_INPUT as QualityInputKey, score: null, weight: null },
                  ].map(({ key, score, weight }, index) => {
                    const unmeasured = missing.has(key);
                    return (
                      <li
                        key={key}
                        className={index > 0 ? "border-t" : ""}
                        style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                      >
                        <Spine state={unmeasured ? "idle" : "done"}>
                          <div className="px-4 py-3">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                                {qualityInputLabel(key)}
                              </span>
                              <span className="flex items-center gap-3 text-[length:var(--ac-text-xs)]">
                                {weight !== null && (
                                  <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
                                    {Math.round(weight * 100)}% of the band
                                  </span>
                                )}
                                {unmeasured ? (
                                  <StatusDot tone="idle" label="not measured" />
                                ) : (
                                  <span className="ac-num font-semibold" style={{ color: "var(--ac-ink)" }}>
                                    {score === null ? "—" : `${Math.round(score * 100)}%`}
                                  </span>
                                )}
                              </span>
                            </div>
                            <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                              {QUALITY_COMPONENT_SOURCES[key]}
                            </p>
                            {unmeasured && (
                              <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                                Nothing has been recorded for this yet. It is left out of the average entirely — it is
                                not scored as a zero.
                              </p>
                            )}
                          </div>
                        </Spine>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            </Section>

            {completenessGaps.length > 0 && (
              <Section
                label="Profile checks still open"
                action={
                  <Link href="/tutor/profile" {...tutorButton("ghost")}>
                    Fix these <ArrowRight className="size-4" />
                  </Link>
                }
              >
                <Panel>
                  <ul className="flex flex-wrap gap-2 px-4 py-3">
                    {completenessGaps.map((gap) => (
                      <li
                        key={gap}
                        className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1 text-[length:var(--ac-text-xs)]"
                        style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
                      >
                        {gap}
                      </li>
                    ))}
                  </ul>
                </Panel>
              </Section>
            )}

            <Section label="Your last seven days">
              <Panel>
                {digest.length === 0 ? (
                  <p className="px-4 py-3" style={{ color: "var(--ac-ink-2)" }}>
                    Nothing to report for the last week.
                  </p>
                ) : (
                  <ul>
                    {digest.map((line, index) => (
                      <li
                        key={`${line.text}-${index}`}
                        className={`px-4 py-2.5 ${index > 0 ? "border-t" : ""}`}
                        style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                      >
                        {line.href ? (
                          <Link
                            href={line.href}
                            className="flex items-center justify-between gap-3"
                            style={{ color: line.tone === "action" ? "var(--ac-warn)" : "var(--ac-ink-2)" }}
                          >
                            {line.text} <ArrowRight className="size-4 shrink-0" />
                          </Link>
                        ) : (
                          <span style={{ color: "var(--ac-ink-2)" }}>{line.text}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
              <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                This is the weekly digest. It is shown here every time you open the page, and if you choose the digest
                for any notification under Messages it is emailed to you every Monday as well.
              </p>
            </Section>
          </>
        }
        status={
          <>
            <StandingPanel measures={toStandingPanelMeasures(standing.measures)} label="Your four measures" />

            <Section label="Rank">
              <Panel>
                <p className="px-4 py-3.5" style={{ color: "var(--ac-ink-2)" }}>
                  {rank
                    ? rankSentence(rank.position, rank.peers, rank.scope)
                    : "You are not ranked yet. A rank needs a subject and a city on your profile, and a quality score computed from them."}
                </p>
              </Panel>
            </Section>

            {standing.unmeasured.length > 0 && (
              <Section label="Not measured yet">
                <Panel>
                  <p className="px-4 py-3.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    {standing.measures.length - standing.unmeasured.length} of {standing.measures.length} measures have
                    enough data. The rest stay blank rather than showing a figure nobody measured.
                  </p>
                </Panel>
              </Section>
            )}
          </>
        }
      />
    </div>
  );
}
