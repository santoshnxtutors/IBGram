"use client";

import { useEffect, useState } from "react";

import { InlineError, Panel, Skeleton, tutorButton } from "@/components/tutor";
import { fetchTutorOverview, setTutorHidden, type TutorPublicState } from "@/lib/tutor/overview";

import { loadMyPageTraffic } from "./page-traffic";

type PageTraffic = Awaited<ReturnType<typeof loadMyPageTraffic>>;

/**
 * Pause and resume yourself.
 *
 * The switch already existed and already works — `POST /api/tutor/visibility/`
 * flips `Tutor.status` between `active` and `paused`, which every public
 * surface filters on. What was missing is the only thing a tutor actually
 * needs before touching it: what it DOES, in words, before they press it.
 *
 * So the consequence is stated in full, on both sides of the switch, and it
 * says the reassuring half too — existing students are unaffected. A tutor who
 * cannot tell whether pausing cancels their classes does not pause; they go
 * quiet on their students instead, which is worse for everyone.
 */

/** The sentence the brief asks for, verbatim, plus which way the press goes. */
const EFFECT = {
  pausing:
    "While you are paused you will not appear in search or receive new requests; existing students are unaffected — their classes, chats and payments carry on exactly as they are.",
  live: "You are listed on the Find a Tutor page and can receive new requests. Pausing stops the new ones without touching anything you already have.",
} as const;

export function Visibility() {
  const [state, setState] = useState<TutorPublicState | null>(null);
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [traffic, setTraffic] = useState<PageTraffic | null>(null);

  useEffect(() => {
    fetchTutorOverview().then(({ tutor }) => {
      setState(tutor?.publicState ?? "offline");
      setSlug(tutor?.slug ?? "");
    });
  }, []);

  // Asked only while the page is live, beside the link to it, and in its own
  // effect: Search Console is a slow external call and the pause switch must
  // not wait on it.
  const live = state === "live" && slug !== "";
  useEffect(() => {
    if (!live) return;
    let active = true;
    loadMyPageTraffic()
      .then((next) => active && setTraffic(next))
      .catch(() => active && setTraffic({ state: "unavailable" }));
    return () => {
      active = false;
    };
  }, [live]);

  if (state === null) return <Skeleton lines={1} height={116} label="Checking your visibility" />;

  const hidden = state === "hidden";
  const canToggle = state === "live" || state === "hidden";

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await setTutorHidden(!hidden);
      setState(hidden ? "live" : "hidden");
    } catch (err) {
      setError(err instanceof Error ? err.message : "We could not change your visibility. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // A soft wash with readable words; orange is only ever the dot.
  const headline =
    state === "pending"
      ? { label: "Waiting for approval", background: "var(--ac-navy-50)", color: "var(--ac-navy-900)", dot: null }
      : state === "offline"
        ? { label: "Not listed yet", background: "var(--ac-surface-2)", color: "var(--ac-ink-2)", dot: null }
        : hidden
          ? { label: "Paused — not listed", background: "var(--tu-attention-soft)", color: "var(--ac-ink)", dot: "var(--tu-attention)" }
          : { label: "Live on IB Gram", background: "var(--tu-money-soft)", color: "var(--tu-money)", dot: "var(--tu-money-fill)" };

  return (
    <Panel>
      <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <span
            className="inline-flex min-h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-semibold"
            style={{ background: headline.background, color: headline.color }}
          >
            {headline.dot && <span aria-hidden className="size-2 rounded-full" style={{ background: headline.dot }} />}
            {headline.label}
          </span>
          {canToggle && (
            <button type="button" onClick={toggle} disabled={busy} {...tutorButton(hidden ? "primary" : "ghost")}>
              {busy ? "Saving…" : hidden ? "Go live again" : "Pause my profile"}
            </button>
          )}
        </div>

        <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          {state === "pending"
            ? "Our team reviews every new profile. You go live as soon as it is approved — nothing for you to do here."
            : state === "offline"
              ? "Finish your profile and submit it for review. This switch turns on once you are published."
              : hidden
                ? EFFECT.pausing
                : EFFECT.live}
        </p>

        {!hidden && canToggle && (
          <p className="max-w-[62ch] text-[14px]" style={{ color: "var(--ac-ink-3)" }}>
            {EFFECT.pausing}
          </p>
        )}

        {live && (
          <>
            <a
              href={`/tutor-profile/${slug}/`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-6 items-center self-start font-semibold underline underline-offset-2"
              style={{ color: "var(--ac-navy-700)" }}
            >
              See your public page as a visitor
            </a>
            <Traffic traffic={traffic} />
          </>
        )}

        {error && <InlineError>{error}</InlineError>}
      </div>
    </Panel>
  );
}

/**
 * The page's recent Google search figures, or the sentence for why there are
 * none. Never a strip of zeros: a 0 average position reads as the top result,
 * and "Search Console could not be reached" is not news about the tutor.
 */
function Traffic({ traffic }: { traffic: PageTraffic | null }) {
  if (traffic === null) return <Skeleton lines={1} height={64} label="Loading your search traffic" />;

  if (traffic.state === "unavailable") {
    return (
      <p className="max-w-[62ch] text-[14px]" style={{ color: "var(--ac-ink-3)" }}>
        Google search figures for your page are not available right now. Check back later.
      </p>
    );
  }

  if (traffic.state === "none") {
    return (
      <p className="max-w-[62ch] text-[14px]" style={{ color: "var(--ac-ink-3)" }}>
        Your page did not appear in Google search ({traffic.rangeLabel}). New pages usually take a few weeks to
        start showing.
      </p>
    );
  }

  const figures = [
    ["Impressions", traffic.impressions.toLocaleString("en-IN")],
    ["Clicks", traffic.clicks.toLocaleString("en-IN")],
    ["Avg position", traffic.position.toFixed(1)],
  ] as const;

  // Label and value pairs on the panel itself, as Bank details does: a
  // bordered rail in here would be a box inside a box.
  return (
    <div className="flex flex-col gap-2 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
      <dl className="flex flex-wrap gap-x-10 gap-y-3">
        {figures.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="ac-section">{label}</dt>
            <dd className="tu-fig mt-0.5 text-[20px] leading-7" style={{ color: "var(--ac-navy-900)" }}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        Google search, {traffic.rangeLabel}. Position 1 is the top result.
      </p>
    </div>
  );
}
