"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarCheck, ChevronDown, Home, MessageCircle, Monitor } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { MetricRail, Panel, Section, TrackMeter, tutorButton } from "@/components/tutor";

const WHATSAPP_DISPLAY = "+91 74393 68115";
const WHATSAPP_URL = `https://wa.me/917439368115?text=${encodeURIComponent(
  "Hi IB Gram, I'm a tutor on IB Gram and have a question about the tutor policy.",
)}`;
const ONLINE_SHARE = 0.7;
const HOME_FIRST_MONTH_SHARE = 0.5;

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const pct = (share: number) => `${Math.round(share * 100)}%`;

const FIELD = "h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-base)] outline-none";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

const FAQS = [
  { q: "How is home tuition shared?", a: "The first month's fee for each new home student is split 50-50. From the second month, 100% of the fee is yours." },
  { q: "How much of an online class fee do I keep?", a: "70% of every online class fee is yours, every month. The 30% platform fee covers finding students, fee collection and support." },
  { q: "When do I get paid?", a: "Once a month, on the 1st, for all classes held the month before. September's fees are deposited on 1 October. If the 1st is a Sunday or bank holiday, it goes out the next working day." },
  { q: "What if a family pays late?", a: "We collect fees and chase late payments, never you. A late fee is added to your next payout as soon as we receive it." },
  { q: "Who do I ask about anything else?", a: `WhatsApp the IB Gram team on ${WHATSAPP_DISPLAY}. We reply on WhatsApp.` },
];

/**
 * IB Gram's revenue-share policy for tutors, with a live earnings calculator.
 *
 * No title of its own: the route's `PageTitle` owns the only `h1`, and this
 * block inherits the page column rather than centring itself narrower than
 * the panels above and below it.
 *
 * `Number()` on the fee is safe here and nowhere near the payout path — these
 * are figures a tutor types into a what-if calculator, not a Decimal column.
 */
export function TutorPolicy() {
  const [mode, setMode] = useState<"home" | "online">("home");
  const [fee, setFee] = useState("1000");
  const [homeFee, setHomeFee] = useState("16000");
  const [perWeek, setPerWeek] = useState(4);
  const [open, setOpen] = useState<number | null>(0);

  const feeValue = Math.max(0, Number(fee) || 0);
  const yours = feeValue * ONLINE_SHARE;
  const monthly = yours * perWeek * 4;
  const homeValue = Math.max(0, Number(homeFee) || 0);
  const homeFirst = homeValue * HOME_FIRST_MONTH_SHARE;

  return (
    <div className="flex flex-col gap-7">
      <Section
        label="Earnings calculator"
        action={
          <div className="flex flex-wrap gap-2" role="group" aria-label="Which kind of teaching">
            {(["home", "online"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                aria-pressed={mode === m}
                {...tutorButton(mode === m ? "primary" : "ghost")}
              >
                {m === "home" ? "Home tuition" : "Online"}
              </button>
            ))}
          </div>
        }
      >
        {/* The rail is a sibling of the input panel, not inside it: a bordered
            rail nested in a bordered panel is the card-in-a-card the redesign
            removed. */}
        <div className="flex flex-col gap-3">
          {mode === "home" ? (
            <>
              <Panel>
                <div className="px-4 py-4">
                  <Field id="homeFee" label="Monthly fee for the student (₹)" hint="What the family pays you each month.">
                    <input
                      id="homeFee"
                      type="number"
                      min="0"
                      inputMode="numeric"
                      value={homeFee}
                      onChange={(e) => setHomeFee(e.target.value)}
                      className={`${FIELD} ac-num`}
                      style={FIELD_STYLE}
                    />
                  </Field>
                </div>
              </Panel>
              <MetricRail
                metrics={[
                  { id: "home-you-first", label: "You, month 1", value: inr(homeFirst) },
                  { id: "home-ibgram", label: "IB Gram, month 1", value: inr(homeValue - homeFirst) },
                  { id: "home-you-after", label: "You, month 2 on", value: inr(homeValue) },
                ]}
              />
              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                The 50-50 split applies once per new student, to the first month only.
              </p>
            </>
          ) : (
            <>
              <Panel>
                <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:grid-cols-2">
                  <Field id="classFee" label="Fee per class (₹)" hint="What the family pays for one class.">
                    <input
                      id="classFee"
                      type="number"
                      min="0"
                      inputMode="numeric"
                      value={fee}
                      onChange={(e) => setFee(e.target.value)}
                      className={`${FIELD} ac-num`}
                      style={FIELD_STYLE}
                    />
                  </Field>
                  <Field
                    id="perWeek"
                    label={`Classes per week — ${perWeek}`}
                    hint="Your month below assumes four weeks."
                  >
                    <input
                      id="perWeek"
                      type="range"
                      min={1}
                      max={30}
                      value={perWeek}
                      onChange={(e) => setPerWeek(Number(e.target.value))}
                      className="h-11 w-full"
                      style={{ accentColor: "var(--ac-navy-500)" }}
                    />
                  </Field>
                </div>
              </Panel>
              <MetricRail
                metrics={[
                  { id: "online-you", label: "You, per class", value: inr(yours) },
                  { id: "online-ibgram", label: "IB Gram, per class", value: inr(feeValue - yours) },
                  { id: "online-month", label: "Your month", value: inr(monthly), hint: `${perWeek} a week × 4 weeks` },
                ]}
              />
              {/* Labels and meter both read from ONLINE_SHARE, so a change to
                  the split cannot leave the bar saying one thing and the
                  figures another — which a hardcoded 70% width did. */}
              <div>
                <div className="flex items-center justify-between text-[length:var(--ac-text-xs)]">
                  <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                    You · {pct(ONLINE_SHARE)}
                  </span>
                  <span style={{ color: "var(--ac-ink-3)" }}>IB Gram · {pct(1 - ONLINE_SHARE)}</span>
                </div>
                <TrackMeter className="mt-1.5" value={ONLINE_SHARE * 100} max={100} tone="info" />
              </div>
            </>
          )}
        </div>
      </Section>

      <Section label="How your share is worked out">
        <Panel>
          <ul>
            <SplitRow icon={Monitor} title="Online classes">
              A fixed split every month: <Strong>70% to you, 30% platform fee</Strong>.
            </SplitRow>
            <SplitRow icon={Home} title="Home tuition" divider>
              First month <Strong>50-50</Strong>, then <Strong>100% yours</Strong> from month 2.
            </SplitRow>
            <SplitRow icon={CalendarCheck} title="Monthly payouts, on the 1st" divider>
              Paid once a month, not daily. Fees for all classes in a month reach you on the 1st of the next month:{" "}
              <Strong>September&apos;s fees are deposited on 1 October</Strong>.{" "}
              <Link href="/tutor-policy/" className="font-semibold" style={{ color: "var(--ac-azure-600)" }}>
                Read the full tutor policy
              </Link>
            </SplitRow>
          </ul>
        </Panel>
      </Section>

      <Section label="Questions tutors ask">
        <Panel>
          {FAQS.map((faq, index) => (
            <div
              key={faq.q}
              className={index > 0 ? "border-t" : ""}
              style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
            >
              <button
                type="button"
                onClick={() => setOpen(open === index ? null : index)}
                aria-expanded={open === index}
                className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left font-semibold transition-colors hover:bg-[var(--ac-surface-2)]"
                style={{ color: "var(--ac-ink)" }}
              >
                <span className="min-w-0">{faq.q}</span>
                <ChevronDown
                  className={`size-4 shrink-0 transition-transform ${open === index ? "rotate-180" : ""}`}
                  style={{ color: "var(--ac-ink-3)" }}
                />
              </button>
              {open === index && (
                <p className="px-4 pb-3.5" style={{ color: "var(--ac-ink-2)" }}>
                  {faq.a}
                </p>
              )}
            </div>
          ))}
        </Panel>
      </Section>

      <Section label="Still not sure">
        <Panel>
          <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                Questions about the policy or your earnings?
              </p>
              <p style={{ color: "var(--ac-ink-2)" }}>
                WhatsApp the IB Gram team on {WHATSAPP_DISPLAY}. We reply on WhatsApp.
              </p>
            </div>
            <a href={WHATSAPP_URL} target="_blank" rel="noreferrer" {...tutorButton("primary", "shrink-0")}>
              <MessageCircle className="size-4" /> WhatsApp us
            </a>
          </div>
        </Panel>
      </Section>
    </div>
  );
}

function Strong({ children }: { children: ReactNode }) {
  return (
    <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
      {children}
    </span>
  );
}

function SplitRow({
  icon: Icon,
  title,
  divider,
  children,
}: {
  icon: LucideIcon;
  title: string;
  divider?: boolean;
  children: ReactNode;
}) {
  return (
    <li className={divider ? "border-t" : ""} style={divider ? { borderColor: "var(--ac-line)" } : undefined}>
      <div className="flex items-start gap-3 px-4 py-3.5">
        <Icon className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} aria-hidden />
        <div className="min-w-0">
          {/* h3 under the Section's h2, which sits under the route's single h1. */}
          <h3 className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            {title}
          </h3>
          <p className="mt-0.5" style={{ color: "var(--ac-ink-2)" }}>
            {children}
          </p>
        </div>
      </div>
    </li>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      {children}
      <span style={{ color: "var(--ac-ink-3)" }}>{hint}</span>
    </div>
  );
}
