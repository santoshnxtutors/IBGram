import Link from "next/link";
import { ArrowRight } from "lucide-react";

import {
  EmptyInvite,
  GroupNav,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  SplitColumns,
  StandingPanel,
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
import { QUALITY_COMPONENT_SOURCES } from "@/lib/quality/inputs";

import { loadDigest, loadStanding } from "../_lib/t5-data";
import { toStandingPanelMeasures } from "../_lib/t5-view";
import { rankSentence } from "../_lib/t5-view";

export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

export default async function TutorStandingPage() {
  const [load, digest] = await Promise.all([loadStanding(), loadDigest()]);

  if (!load) {
    return (
      <div className="flex flex-col gap-6 md:gap-8">
        <PageTitle title="Your standing" lede="How IB Gram measures you, and what moves each number.">
          <GroupNav group="profile" label="Profile sections" />
        </PageTitle>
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
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Your standing"
        lede="Four measures, the sentence that moves each one, and every number they are built from. If you cannot check a score, you should not be asked to trust it."
      >
        <GroupNav group="profile" label="Profile sections" />
      </PageTitle>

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
                          <div className="px-4 py-3.5 md:px-5">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <span className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                                {qualityInputLabel(key)}
                              </span>
                              <span className="flex items-center gap-3">
                                {weight !== null && (
                                  <span className="tu-fig text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                                    {Math.round(weight * 100)}% of the band
                                  </span>
                                )}
                                {unmeasured ? (
                                  <span
                                    className="inline-flex min-h-6 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold"
                                    style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
                                  >
                                    Not measured
                                  </span>
                                ) : (
                                  <span className="tu-fig text-[17px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                                    {score === null ? "—" : `${Math.round(score * 100)}%`}
                                  </span>
                                )}
                              </span>
                            </div>
                            <p className="mt-1 max-w-[68ch] text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                              {QUALITY_COMPONENT_SOURCES[key]}
                            </p>
                            {unmeasured && (
                              <p className="mt-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
                    Fix these <ArrowRight aria-hidden className="size-4" />
                  </Link>
                }
              >
                <Panel>
                  <ul className="flex flex-wrap gap-2 px-4 py-4 md:px-5">
                    {completenessGaps.map((gap) => (
                      <li
                        key={gap}
                        className="inline-flex min-h-7 items-center rounded-full px-3 text-[13px] font-semibold"
                        style={{ background: "var(--tu-attention-soft)", color: "var(--ac-ink)" }}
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
                  <p className="px-4 py-4 md:px-5" style={{ color: "var(--ac-ink-2)" }}>
                    Nothing to report for the last week.
                  </p>
                ) : (
                  <ul>
                    {digest.map((line, index) => (
                      <li
                        key={`${line.text}-${index}`}
                        className={index > 0 ? "border-t" : ""}
                        style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                      >
                        {line.href ? (
                          <Link
                            href={line.href}
                            className="tu-row-link flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 md:px-5"
                            style={{ color: line.tone === "action" ? "var(--ac-ink)" : "var(--ac-ink-2)" }}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              {/* What needs the tutor gets the orange dot; the words stay ink. */}
                              {line.tone === "action" && (
                                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: "var(--tu-attention)" }} />
                              )}
                              <span className={line.tone === "action" ? "font-semibold" : undefined}>{line.text}</span>
                            </span>
                            <ArrowRight aria-hidden className="size-4 shrink-0" />
                          </Link>
                        ) : (
                          <span className="block px-4 py-2.5 md:px-5" style={{ color: "var(--ac-ink-2)" }}>
                            {line.text}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
              <p className="mt-2 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
                <p className="px-4 py-4 md:px-5" style={{ color: "var(--ac-ink-2)" }}>
                  {rank
                    ? rankSentence(rank.position, rank.peers, rank.scope)
                    : "You are not ranked yet. A rank needs a subject and a city on your profile, and a quality score computed from them."}
                </p>
              </Panel>
            </Section>

            {standing.unmeasured.length > 0 && (
              <Section label="Not measured yet">
                <Panel>
                  <p className="px-4 py-4 text-[14px] md:px-5" style={{ color: "var(--ac-ink-2)" }}>
                    <span className="tu-fig font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {standing.measures.length - standing.unmeasured.length} of {standing.measures.length}
                    </span>{" "}
                    measures have enough data. The rest stay blank rather than showing a figure nobody measured.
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
