"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, ShieldCheck, X } from "lucide-react";

import { BookDemoModal } from "@/components/booking/BookDemoModal";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
import { rememberReturnTo } from "@/lib/return-to";
import type { Tutor } from "@/lib/tutor-data";
import { rateInUsd } from "@/lib/rate-in-usd";
import { getUsdPerInr } from "./usd-rate";

/**
 * `rate` is optional: a caller that may not show a price passes none, and the
 * popup then has no Rate cell at all rather than an empty one.
 */
export type QuickViewTutor = Pick<
  Tutor,
  "id" | "slug" | "name" | "subject" | "grade" | "rating" | "experience" | "image" | "bio"
> &
  Partial<Pick<Tutor, "rate">>;

/**
 * The tutor popup. ONE component for every page that shows tutor cards, so the
 * popup a visitor gets does not depend on which page they clicked from.
 */
export function TutorQuickView({
  tutor,
  onClose,
  usdPerInr: given,
}: {
  tutor: QuickViewTutor | null;
  onClose: () => void;
  /** Pass it when the page already has it; otherwise it is fetched on open. */
  usdPerInr?: number | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useCurrentUser();
  const [inUsd, setInUsd] = useState(false);
  const [fetched, setFetched] = useState<number | null>(null);
  // Held apart from `tutor`: the demo modal must outlive the popup's exit.
  const [demoFor, setDemoFor] = useState<QuickViewTutor | null>(null);
  const usdPerInr = given ?? fetched;
  const open = tutor !== null;
  const rate = tutor?.rate?.trim() || null;

  useEffect(() => {
    // No price shown, so no exchange rate needed.
    if (!open || given !== undefined || !rate) return;
    let live = true;
    getUsdPerInr().then(
      (value) => live && setFetched(value),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [open, given, rate]);

  // No page scroll behind the popup, and the visitor stays where they were.
  useEffect(() => {
    if (!open) return;
    const y = window.scrollY;
    const from = window.location.pathname;
    Object.assign(document.body.style, { overflow: "hidden", position: "fixed", width: "100%", top: `-${y}px` });
    return () => {
      Object.assign(document.body.style, { overflow: "", position: "", width: "", top: "" });
      // Not after "Full Profile": the next page starts at its own top.
      if (window.location.pathname === from) window.scrollTo(0, y);
    };
  }, [open]);

  /** Book a demo, or sign in first and come straight back. */
  const bookDemo = (chosen: QuickViewTutor) => {
    if (!user) {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      router.push(`/login/?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setDemoFor(chosen);
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <>
      <AnimatePresence>
        {tutor && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 md:p-8">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onClose}
              className="absolute inset-0 bg-background/80 backdrop-blur-2xl"
            />
            {[tutor].map((tutor) => (
              <motion.div
                key="expanded"
                layoutId={`card-${tutor.id}`}
                className="glassmorphism-heavy relative flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden overflow-y-auto rounded-[2.5rem] border border-border bg-card shadow-3xl md:flex-row"
              >
                <button
                  onClick={onClose}
                  aria-label="Close tutor details"
                  className="absolute right-4 top-4 z-20 flex size-10 items-center justify-center rounded-full border border-border bg-background/50 backdrop-blur-md transition-colors hover:bg-muted md:right-6 md:top-6"
                >
                  <X className="size-5" />
                </button>
                {/* Shorter photo on phones so the name, price and both buttons
                    sit higher instead of below the fold. */}
                <div className="relative flex h-56 w-full shrink-0 items-center justify-center border-b border-border/50 bg-muted/20 sm:h-72 md:h-auto md:w-[42%] md:min-h-[560px] md:border-b-0 md:border-r">
                  <motion.div layoutId={`avatar-${tutor.id}`} className="absolute inset-0 flex items-center justify-center bg-muted">
                    {tutor.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={tutor.image} alt={tutor.name} className="absolute inset-0 size-full object-cover object-top" />
                    ) : (
                      <span className="text-6xl font-bold text-muted-foreground">{tutor.name.charAt(0)}</span>
                    )}
                  </motion.div>
                </div>
                <div className="flex min-w-0 flex-1 flex-col p-6 sm:p-8 md:p-10">
                  <motion.h3
                    layoutId={`name-${tutor.id}`}
                    className="mb-1 flex items-center gap-2 text-2xl font-black tracking-tight text-foreground sm:text-3xl"
                  >
                    {tutor.name} <ShieldCheck className="size-6 shrink-0 text-primary" />
                  </motion.h3>
                  <motion.p layoutId={`subject-${tutor.id}`} className="mb-5 text-lg font-bold text-primary sm:text-xl md:mb-8">
                    {tutor.subject} ({tutor.grade})
                  </motion.p>

                  <motion.div layoutId={`stats-${tutor.id}`} className="mb-5 flex items-center gap-6 md:mb-8">
                    {/**
                      * The rating cell appears ONLY when there is a rating.
                      *
                      * Roughly half the published tutors have no reviews yet,
                      * and this used to render a hard "0" under the word
                      * RATING. Nobody reads that as "new" — they read it as a
                      * tutor who has been rated zero, which is the worst thing
                      * a profile can say and is not true.
                      *
                      * An absent cell says nothing, which is accurate. The
                      * two cells beside it are always populated, so the row
                      * never looks broken.
                      */}
                    {tutor.rating > 0 ? (
                      <>
                        <div className="text-center">
                          <div className="text-2xl font-black">{tutor.rating}</div>
                          <div className="text-[11px] font-extrabold uppercase tracking-tighter text-muted-foreground">
                            Rating
                          </div>
                        </div>
                        <div className="h-8 w-px bg-border" />
                      </>
                    ) : null}
                    <div className="text-center">
                      <div className="text-2xl font-black">{tutor.experience}</div>
                      <div className="text-[11px] font-extrabold uppercase tracking-tighter text-muted-foreground">Exp</div>
                    </div>
                    {rate ? (
                      <>
                        <div className="h-8 w-px bg-border" />
                        <div className="text-center">
                          <div className="text-2xl font-black">{(inUsd && rateInUsd(rate, usdPerInr)) || rate}</div>
                          <div className="text-[11px] font-extrabold uppercase tracking-tighter text-muted-foreground">
                            Rate
                          </div>
                          {rateInUsd(rate, usdPerInr) ? (
                            <button
                              type="button"
                              onClick={() => setInUsd((value) => !value)}
                              aria-pressed={inUsd}
                              className="mt-1 text-xs font-bold text-primary underline-offset-2 hover:underline"
                            >
                              {inUsd ? "See in ₹" : "See in $"}
                            </button>
                          ) : null}
                        </div>
                      </>
                    ) : null}
                  </motion.div>

                  <div className="flex min-w-0 flex-1 flex-col gap-5 md:gap-6">
                    {/* No bio, no heading: an empty "Professional Biography"
                        block just pushed the buttons down. */}
                    {tutor.bio?.trim() ? (
                      <div className="min-w-0 flex-1">
                        <h4 className="mb-3 flex items-center gap-2 text-xs font-black uppercase tracking-[0.2em] text-muted-foreground">
                          Professional Biography
                        </h4>
                        <p className="text-base leading-relaxed text-card-foreground line-clamp-4 sm:line-clamp-6 md:line-clamp-none">{tutor.bio}</p>
                      </div>
                    ) : null}
                    {/**
                      * The demo button grows; the link does not.
                      *
                      * Both used to be `flex-1` with a `gap-6`, so the width
                      * was split evenly and "Full Profile" — which needs one
                      * line and an arrow — got about 150px and wrapped
                      * mid-phrase. A two-line link beside a one-line button
                      * reads as a layout bug, which it was.
                      *
                      * `shrink-0` + `whitespace-nowrap` means the link always
                      * takes exactly the space its words need and the primary
                      * action absorbs the rest.
                      *
                      * On phones the two are equal full-width buttons, one
                      * above the other: the row cannot fit both at 360px, and
                      * a full-width button over a left-aligned link looked
                      * unfinished.
                      */}
                    <div className="mt-auto grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-center sm:gap-4 sm:pt-4">
                      {/**
                        * "Book a free demo", not "Message".
                        *
                        * Messaging is not the decision a parent came here to
                        * make, and it is the slower of the two paths by a day
                        * or more — they write, they wait, they lose interest.
                        * A demo is the actual next step: a free lesson, no
                        * card, which is what turns a profile into a booking.
                        *
                        * It is the PRIMARY action here, so it is filled
                        * rather than outlined — the old outline put equal
                        * weight on a button nobody needed to press first.
                        */}
                      <Button
                        onClick={() => bookDemo(tutor)}
                        className="h-12 w-full rounded-2xl text-base font-black sm:h-14 sm:w-auto sm:min-w-[12rem] sm:flex-1 sm:text-lg"
                      >
                        Book a free demo
                      </Button>
                      <button
                        onClick={() => {
                          rememberReturnTo("tutor-profile", pathname);
                          router.push(`/tutor-profile/${tutor.slug ?? tutor.id}`);
                        }}
                        className="group flex h-12 w-full items-center justify-center gap-1 whitespace-nowrap rounded-2xl border border-primary/30 px-4 text-base font-bold text-primary transition-colors hover:bg-primary/5 sm:h-auto sm:min-h-14 sm:w-auto sm:shrink-0 sm:justify-start sm:rounded-none sm:border-0 sm:px-2 sm:text-lg sm:hover:bg-transparent sm:hover:text-primary/80"
                      >
                        Full Profile <ArrowRight className="ml-1 size-4 transition-transform group-hover:translate-x-1 sm:ml-2 sm:size-5" />
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        )}
      </AnimatePresence>

      <BookDemoModal
        open={demoFor !== null}
        onClose={() => setDemoFor(null)}
        tutorId={String(demoFor?.id ?? "")}
        tutorName={demoFor?.name ?? ""}
        defaultSubject={demoFor?.subject}
      />
    </>,
    document.body,
  );
}
