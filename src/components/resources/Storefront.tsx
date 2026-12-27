"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowRight, Check, Users } from "lucide-react";

import { priceLabel, usdReference, type PriceView } from "@/lib/resources/money";
import { mypPick, packSaving, stepUp, type DpCourse, type DpOffer, type MathsLevel, type MypOffer, type MypSpan } from "@/lib/resources/storefront";
import type { ChoiceOption } from "@/lib/resources/types";

import { useBuyerCurrency } from "./BuyCard";
import { Price } from "./PriceTag";
import { SubjectMark } from "./SubjectMark";

/**
 * The shelf on /resources/, laid out as the decision a family makes: DP Maths
 * is two courses with their ways in, MYP is two short questions that lead to
 * one pack (with the smaller products beside it), then the Family Pass. One
 * currency picker sets every price. Every product is a link in the server's
 * HTML; the two questions only hide, so search engines see the whole range.
 */

type Prices = Record<string, Record<string, PriceView>>;
export type FamilyOffer = { slug: string; summary: string };

const n = (value: number) => value.toLocaleString("en");
const href = (slug: string) => `/resources/${slug}/`;
const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

const CURRENCY_NAMES = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "currency" }) : null;

function CurrencyPicker({ codes, value, onPick }: { codes: string[]; value: string; onPick: (code: string) => void }) {
  if (codes.length < 2) return null;
  return (
    <label className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap text-[14px] max-md:self-start font-semibold text-muted-foreground">
      Prices in
      <select
        value={value}
        onChange={(event) => onPick(event.target.value)}
        className={`h-11 min-w-0 max-w-56 cursor-pointer rounded-xl border border-input bg-card px-3 text-[14px] font-bold text-foreground ${focus}`}
      >
        {codes.map((code) => (
          <option key={code} value={code}>
            {code} · {CURRENCY_NAMES?.of(code) ?? code}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One way to buy: what it is, how long it lasts, what it costs. The whole row is the link. */
function OfferRow({ slug, title, name, note, mark, price }: { slug: string; title: string; name: ReactNode; note: ReactNode; mark?: ReactNode; price: PriceView | undefined }) {
  return (
    <Link href={href(slug)} title={title} className={`group flex min-w-0 items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-accent/60 sm:px-6 ${focus} focus-visible:-outline-offset-2`}>
      {mark}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold leading-snug text-foreground">{name}</span>
        <span className="mt-0.5 block text-[13px] font-medium leading-snug text-muted-foreground">{note}</span>
      </span>
      <Price price={price} usd="below" className="shrink-0 text-right text-[16px] font-extrabold tabular-nums tracking-[-0.015em] text-foreground max-sm:[&>s]:mr-0 max-sm:[&>s]:block" />
      <ArrowRight aria-hidden className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

/* ── IB Diploma ────────────────────────────────────────────────────── */

const DP_ABOUT: Record<string, { name: string; line: string }> = {
  AA: { name: "Analysis and Approaches", line: "Algebra, functions, proof and calculus, with and without a calculator." },
  AI: { name: "Applications and Interpretation", line: "Modelling, statistics and real data, always with a calculator." },
};

const DP_WAY: Record<Exclude<ChoiceOption, "full">, { name: string; note: (access: string, code: string | null) => string }> = {
  sl: { name: "SL only", note: (access) => `${access} of access` },
  exam: { name: "Exam pass, SL + HL", note: (access) => `Open ${access}` },
  "exam-sl": { name: "Exam pass, SL only", note: (access) => `Open ${access}` },
  trial: { name: "7-day trial, SL + HL", note: (_, code) => (code ? `Its price comes off an ${code} course bought within 30 days` : "Its price comes off a course bought within 30 days") },
};

/** Drawn, not photographed: what each course is about, in one line. */
function DpDrawing({ code }: { code: string | null }) {
  return (
    <svg aria-hidden viewBox="0 0 200 88" className="h-22 w-50 shrink-0 text-white/25" fill="none" stroke="currentColor" strokeWidth="1">
      <path d="M8 74H194M28 6V84" />
      {code === "AI" ? (
        <>
          {[[44, 62], [60, 66], [74, 50], [92, 54], [106, 40], [124, 44], [140, 28], [158, 32], [176, 16]].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="3" fill="#ffffff" stroke="none" />
          ))}
          <path d="M34 70 188 14" stroke="#f7a035" strokeWidth="2.5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <path d="M34 66C58-14 86-8 108 40S160 92 190 8" stroke="#ffffff" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M40 16.5H104" stroke="#f7a035" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="72" cy="16.5" r="3.5" fill="#f7a035" stroke="none" />
        </>
      )}
    </svg>
  );
}

function DpCard({ course, price }: { course: DpCourse; price: (slug: string) => PriceView | undefined }) {
  const about = DP_ABOUT[course.code ?? ""];
  const full = course.offers.find((offer) => offer.option === "full");
  const ways = course.offers.filter((offer): offer is DpOffer & { option: keyof typeof DP_WAY } => offer.option !== "full");
  if (!full) return null;
  const now = price(full.slug);
  const usd = usdReference(now);
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-[1.25rem] border border-border bg-card">
      <div className="surface-navy flex items-start justify-between gap-4 overflow-hidden bg-[#0f2350] p-5 sm:p-6">
        <div className="min-w-0">
          <h3 className="text-[1.35rem] font-extrabold leading-[1.15] tracking-[-0.02em] text-white text-balance sm:text-[1.6rem]">{course.name}</h3>
          <p className="mt-2 max-w-[34ch] text-[14px] font-medium leading-relaxed text-white/80">{about ? `${about.name}. ${about.line}` : full.title}</p>
        </div>
        <div className="hidden sm:block">
          <DpDrawing code={course.code} />
        </div>
      </div>

      <div className="flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="text-[14px] font-bold text-foreground">Full course, SL + HL · {full.access}</p>
            <p className="mt-1.5 text-[2rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">
              {now?.label ?? "See price"}
              {now?.was ? (
                <s className="ml-2.5 text-[1rem] font-semibold tracking-normal text-muted-foreground" aria-label={`Full price ${now.was.label}`}>
                  {now.was.label}
                </s>
              ) : null}
            </p>
            <p className="mt-2 text-[13px] font-semibold text-muted-foreground">{[usd?.label, now?.was ? now.note : null].filter(Boolean).join(" · ") || "One payment"}</p>
          </div>
          <Link
            href={href(full.slug)}
            title={full.title}
            className={`inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-secondary px-6 text-[15px] font-extrabold text-secondary-foreground transition-[filter] hover:brightness-105 sm:w-auto ${focus}`}
          >
            See the {course.code ?? ""} course <ArrowRight aria-hidden className="size-4" />
          </Link>
        </div>
        <ul className="no-accent-cycle grid gap-2 border-t border-border pt-5 text-[14px] font-medium text-foreground">
          {[full.questions > 0 ? `${n(full.questions)} original questions, each with a worked solution` : null, "Timed mock exams for Papers 1 and 2, and Paper 3 for HL", "HL includes everything in SL"].map((line) =>
            line ? (
              <li key={line} className="flex gap-2.5">
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" /> {line}
              </li>
            ) : null,
          )}
        </ul>
      </div>

      {ways.length > 0 ? (
        <div className="mt-auto border-t border-border bg-background/60">
          <p className="px-5 pb-1 pt-4 text-[13px] font-bold text-muted-foreground sm:px-6">Other ways to take {course.code ?? "this course"}</p>
          <ul className="divide-y divide-border">
            {ways.map((offer) => (
              <li key={offer.slug}>
                <OfferRow slug={offer.slug} title={offer.title} name={DP_WAY[offer.option].name} note={DP_WAY[offer.option].note(offer.access, course.code)} price={price(offer.slug)} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

/* ── MYP ───────────────────────────────────────────────────────────── */

function Question<T extends string>({ legend, hint, options, value, onPick }: { legend: string; hint: string; options: { key: T; label: string; note: string }[]; value: T; onPick: (key: T) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-[17px] font-extrabold tracking-[-0.015em] text-foreground">{legend}</legend>
      <p className="mt-1 text-[14px] font-medium text-muted-foreground">{hint}</p>
      <div className="mt-3.5 grid grid-cols-2 gap-2.5">
        {options.map((option) => (
          <label
            key={option.key}
            className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border border-input bg-card px-3.5 py-3 transition-colors hover:border-primary/60 has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
          >
            <input type="radio" name={legend} value={option.key} checked={value === option.key} onChange={() => onPick(option.key)} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--primary)] outline-none" />
            <span className="min-w-0">
              <span className="block text-[15px] font-bold leading-snug text-foreground">{option.label}</span>
              <span className="mt-0.5 block text-[13px] font-medium leading-snug text-muted-foreground">{option.note}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const list = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const NUMBER = ["", "one", "two", "three", "four", "five", "six"];

function PackCard({ offer, price, saving, currency }: { offer: MypOffer; price: PriceView | undefined; saving: { amount: number; apart: number } | null; currency: string }) {
  const usd = usdReference(price);
  const names = offer.subjects.map((s) => s.name);
  const count = NUMBER[offer.subjects.length] ?? String(offer.subjects.length);
  return (
    <article className="surface-navy flex h-full min-w-0 flex-col gap-6 rounded-[1.25rem] bg-[#0f2350] p-5 text-white sm:p-7">
      <div>
        <h4 className="text-[1.5rem] font-extrabold leading-[1.12] tracking-[-0.025em] text-white text-balance sm:text-[1.85rem]">{offer.subjects.length === 3 ? "All three sciences" : `All ${count} subjects`} in one pack</h4>
        <p className="mt-2 text-[15px] font-medium text-white/80">
          {list(names)}. {offer.access.startsWith("until") ? `Open ${offer.access}.` : `${offer.access} of access.`}
        </p>
      </div>
      <ul className="no-accent-cycle grid gap-2.5 sm:grid-cols-2">
        {offer.subjects.map((s) => (
          <li key={s.slug} className="flex min-w-0 items-center gap-3 rounded-xl bg-white/8 p-2.5">
            <SubjectMark item={s} />
            <span className="min-w-0">
              <span className="block text-[15px] font-bold leading-snug text-white">{s.name}</span>
              {s.questions > 0 ? <span className="block text-[13px] font-medium tabular-nums text-white/75">{n(s.questions)} questions</span> : null}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-auto flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-t border-white/15 pt-5">
        <div className="min-w-0">
          <p className="text-[2.3rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-white">
            {price?.label ?? "See price"}
            {price?.was ? (
              <s className="ml-2.5 text-[1.05rem] font-semibold tracking-normal text-white/70" aria-label={`Full price ${price.was.label}`}>
                {price.was.label}
              </s>
            ) : null}
          </p>
          <p className="mt-2 text-[13px] font-semibold text-white/80">{[usd?.label, price?.was ? price.note : null].filter(Boolean).join(" · ") || "One payment"}</p>
          {saving ? (
            <p className="mt-2 text-[14px] font-bold text-[#f7a035]">
              {priceLabel(saving.amount, currency)} less than the {count} courses one by one ({priceLabel(saving.apart, currency)})
            </p>
          ) : null}
        </div>
        <Link
          href={href(offer.slug)}
          title={offer.title}
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#e8780c] px-6 text-[15px] font-extrabold text-[#0b1530] transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:w-auto"
        >
          See this pack <ArrowRight aria-hidden className="size-4" />
        </Link>
      </div>
    </article>
  );
}

function rowNote(offer: MypOffer, more: number | null, currency: string): string {
  if (more === 0) return "The full pack costs the same today";
  if (more) return `The full pack is only ${priceLabel(more, currency)} more`;
  return offer.questions > 0 ? `${n(offer.questions)} questions` : `${offer.access} of access`;
}

function Myp({ offers, prices, currency, price }: { offers: MypOffer[]; prices: Prices; currency: string; price: (slug: string) => PriceView | undefined }) {
  const [level, setLevel] = useState<MathsLevel>("extended");
  const [span, setSpan] = useState<MypSpan>("both");
  const until = offers.find((offer) => offer.span === "exam")?.access;
  const spans = (
    [
      { key: "both", label: "Years 4 and 5", note: "2 years of access" },
      { key: "exam", label: "MYP 5 exam pass", note: until ? `Open ${until}` : "" },
      { key: "4", label: "MYP 4 only", note: "Grade 9" },
      { key: "5", label: "MYP 5 only", note: "Grade 10" },
    ] as const
  ).filter((option) => offers.some((offer) => offer.span === option.key));
  const { pack, rest } = useMemo(() => mypPick(offers, { span, level }), [offers, span, level]);
  const noMathsInPack = pack && !pack.level;

  return (
    <div className="rounded-[1.5rem] border border-border bg-card p-4 sm:p-6 lg:p-8">
      <div className="grid gap-7 lg:grid-cols-2 lg:gap-10">
        <Question
          legend="Which maths do you take?"
          hint="Your school report or maths teacher will say."
          options={[
            { key: "extended", label: "Extended", note: "Includes all Standard topics" },
            { key: "standard", label: "Standard", note: "Standard topics only" },
          ]}
          value={level}
          onPick={setLevel}
        />
        <Question legend="Which years do you need?" hint="The exam pass has the same questions, for a shorter time." options={[...spans]} value={span} onPick={setSpan} />
      </div>

      <div aria-live="polite" className={`no-accent-cycle mt-7 grid gap-4 ${rest.length > 0 ? "lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]" : ""}`}>
        <div className="min-w-0">
          {offers
            .filter((offer) => offer.bundle)
            .map((offer) => (
              <div key={offer.slug} hidden={offer !== pack} className="h-full">
                <PackCard offer={offer} price={price(offer.slug)} saving={packSaving(offer, prices, currency)} currency={currency} />
              </div>
            ))}
        </div>
        <div hidden={rest.length === 0} className="min-w-0 overflow-hidden rounded-[1.25rem] border border-border">
          <h4 className="border-b border-border bg-background px-5 py-4 text-[16px] font-extrabold tracking-[-0.01em] text-foreground sm:px-6">Or only the part you need</h4>
          <ul className="divide-y divide-border">
            {offers.map((offer) => (
              <li key={offer.slug} hidden={!rest.includes(offer)}>
                <OfferRow
                  slug={offer.slug}
                  title={offer.title}
                  name={list(offer.subjects.map((s) => s.name))}
                  note={rowNote(offer, stepUp(offer, pack, prices, currency), currency)}
                  mark={<SubjectMark item={offer.subjects[0]} className="max-sm:hidden" />}
                  price={price(offer.slug)}
                />
              </li>
            ))}
          </ul>
          {noMathsInPack ? <p className="border-t border-border bg-background px-5 py-3.5 text-[13px] font-medium text-muted-foreground sm:px-6">For this year, Standard Maths is sold on its own.</p> : null}
        </div>
      </div>
    </div>
  );
}

/* ── Family Pass ───────────────────────────────────────────────────── */

function Family({ family, price }: { family: FamilyOffer; price: PriceView | undefined }) {
  const usd = usdReference(price);
  return (
    <Link href={href(family.slug)} className={`group flex flex-col gap-6 rounded-[1.5rem] border border-border bg-card p-5 transition-colors hover:border-primary/60 sm:p-7 lg:flex-row lg:items-center lg:gap-10 ${focus}`}>
      <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[#0f2350] text-white">
        <Users className="size-7" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[1.4rem] font-extrabold leading-tight tracking-[-0.025em] text-foreground sm:text-[1.6rem]">Two children? One Family Pass opens every course</span>
        <span className="mt-2 block max-w-[62ch] text-[15px] font-medium leading-relaxed text-muted-foreground">
          {family.summary}
        </span>
      </span>
      <span className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 lg:flex-col lg:items-end">
        <span className="text-[1.7rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground lg:text-right">
          {price?.label ?? ""}
          {usd ? <span className="mt-1.5 block text-[14px] font-semibold tracking-normal text-muted-foreground">{usd.label}</span> : null}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[15px] font-bold text-primary">
          See the Family Pass <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </span>
    </Link>
  );
}

/* ── The shelf ─────────────────────────────────────────────────────── */

const heading = "text-[clamp(1.75rem,1.2rem+1.7vw,2.6rem)] font-extrabold leading-[1.08] tracking-[-0.035em] text-foreground text-balance";

export function Storefront({ dp, myp, family, prices }: { dp: DpCourse[]; myp: MypOffer[]; family: FamilyOffer | null; prices: Prices }) {
  const codes = useMemo(() => [...new Set(Object.values(prices).flatMap((row) => Object.keys(row)))], [prices]);
  const [currency, choose] = useBuyerCurrency(codes);
  const price = (slug: string) => prices[slug]?.[currency] ?? prices[slug]?.USD ?? prices[slug]?.INR;

  return (
    <div className="flex flex-col gap-16 md:gap-20">
      <div className="flex flex-col gap-16 md:gap-20">
        {dp.length > 0 ? (
          <section id="ib-diploma" aria-labelledby="dp-heading" className="scroll-mt-24">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="max-w-2xl">
                <h2 id="dp-heading" className={heading}>
                  IB Diploma Maths
                </h2>
                <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">Pick the course you take at school. The HL course has all of SL inside it.</p>
              </div>
              <CurrencyPicker codes={codes} value={currency} onPick={choose} />
            </div>
            <div className="no-accent-cycle mt-7 grid gap-5 lg:grid-cols-2">
              {dp.map((course) => (
                <DpCard key={course.key} course={course} price={price} />
              ))}
            </div>
          </section>
        ) : null}

        {myp.length > 0 ? (
          <section id="myp" aria-labelledby="myp-heading" className="scroll-mt-24">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="max-w-2xl">
                <h2 id="myp-heading" className={heading}>
                  MYP 4 and 5
                </h2>
                <p className="mt-3 text-[16px] leading-relaxed text-muted-foreground">Maths and the sciences, with every question part tagged to a criterion, A to D. Answer two questions to see your pack.</p>
              </div>
              <CurrencyPicker codes={codes} value={currency} onPick={choose} />
            </div>
            <div className="no-accent-cycle mt-7">
              <Myp offers={myp} prices={prices} currency={currency} price={price} />
            </div>
          </section>
        ) : null}
      </div>

      {family ? <Family family={family} price={price(family.slug)} /> : null}
    </div>
  );
}
