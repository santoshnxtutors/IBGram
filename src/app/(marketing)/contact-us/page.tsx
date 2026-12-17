import { ResourcesGrid } from "@/components/home/ResourcesGrid";
import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  Clock,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Shield,
  UserRound,
} from "lucide-react";
import { JsonLd } from "@/components/seo-city/JsonLd";
import { SchoolDisclaimer } from "@/components/seo-city/SchoolDisclaimer";
import { CONTACT } from "@/lib/contact";
import { absoluteUrl } from "@/lib/seo/slug-utils";
import { withGscKeywords } from "@/lib/seo/gsc-keywords";
import { ContactFormClient } from "./ContactFormClient";
import {
  contactAfterMessageSteps,
  contactBriefChecklist,
  contactFaqs,
  contactIntroParagraphs,
  contactMetaKeywords,
  contactReassurances,
  contactResponseChannels,
} from "./content";

const pageUrl = absoluteUrl("/contact-us/");
const ogImage = absoluteUrl("/images/ib-gram-city-og.png");

export const metadata: Metadata = withGscKeywords<Metadata>({
  title: { absolute: "Contact IB Gram — A Real Advisor Replies in One Working Day" },
  description:
    "Message the IB Gram advisor team about IB PYP, MYP, DP, Cambridge IGCSE or Edexcel IGCSE tutoring. Email, phone or WhatsApp, read by a human first.",
  keywords: contactMetaKeywords,
  alternates: { canonical: pageUrl },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    url: pageUrl,
    title: "Contact IB Gram — IB & IGCSE Academic Advisors",
    description:
      "Share your IB or IGCSE brief. The advisor team replies with a small, honest tutor shortlist — no pressure, no chatbot.",
    siteName: "IB Gram",
    images: [{ url: ogImage, alt: "Contact IB Gram" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Contact IB Gram — IB & IGCSE Academic Advisors",
    description: "Speak with an IB or IGCSE academic advisor. Email, phone, WhatsApp or contact form.",
    images: [ogImage],
  },
});

export default function ContactUsPage() {
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
      { "@type": "ListItem", position: 2, name: "Contact", item: pageUrl },
    ],
  };

  const orgSchema = {
    "@context": "https://schema.org",
    "@type": "EducationalOrganization",
    name: "IB Gram",
    url: pageUrl,
    email: CONTACT.email,
    telephone: CONTACT.phoneDisplay,
    address: {
      "@type": "PostalAddress",
      streetAddress: `${CONTACT.addressLine1}, ${CONTACT.addressLine2}`,
      addressLocality: CONTACT.addressCity,
      addressRegion: CONTACT.addressState,
      postalCode: CONTACT.addressPostal,
      addressCountry: CONTACT.addressCountry,
    },
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: CONTACT.email,
        telephone: CONTACT.phoneDisplay,
        availableLanguage: ["English", "Hindi"],
        areaServed: "IN",
      },
    ],
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: contactFaqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  };

  const graphSchema = {
    "@context": "https://schema.org",
    "@graph": [breadcrumbSchema, orgSchema, faqSchema],
  };

  const methods = [
    {
      icon: Mail,
      label: "Email",
      value: CONTACT.email,
      hint: "Detailed briefs, school reports, longer questions",
      href: `mailto:${CONTACT.email}`,
      external: false,
    },
    {
      icon: Phone,
      label: "Call",
      value: CONTACT.phoneDisplay,
      hint: "Mon–Sat, 10am–7pm IST",
      href: `tel:${CONTACT.phoneTel}`,
      external: false,
    },
    {
      icon: MessageSquare,
      label: "WhatsApp",
      value: "Chat on WhatsApp",
      hint: "Quick questions or a timetable screenshot",
      href: CONTACT.whatsappUrl,
      external: true,
    },
  ];

  return (
    <div className="relative overflow-x-hidden bg-background pb-20 text-foreground">
      <JsonLd data={graphSchema} />
      <div aria-hidden className="mk-hero-bg pointer-events-none absolute inset-x-0 top-0 h-[560px]" />

      <div className="container relative mx-auto max-w-6xl px-4 pt-10 md:px-6 md:pt-14">
        {/* HERO */}
        <div className="max-w-3xl">
          <p className="mk-eyebrow">Contact IB Gram</p>
          <h1 className="mt-4 text-4xl font-extrabold leading-[1.05] tracking-[-0.035em] text-balance sm:text-5xl md:text-6xl">
            Talk to an IB and IGCSE <span className="text-primary">academic advisor</span>
          </h1>
          <p className="mt-5 max-w-2xl text-[1.0625rem] leading-[1.75] text-muted-foreground text-pretty md:text-lg">
            Tell us the programme, the subject and what is worrying you. A real advisor reads every message and
            replies within one working day with a short tutor shortlist or a clear next step. Tutors applying to
            join can use the same form.
          </p>
          <ul className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[13px] font-semibold text-foreground/75">
            <li className="flex items-center gap-2"><Clock className="size-4 text-primary" /> Reply within one working day</li>
            <li className="flex items-center gap-2"><UserRound className="size-4 text-primary" /> Read by a person, not a bot</li>
            <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-primary" /> First conversation is free</li>
          </ul>
        </div>

        {/* FORM + CONTACT INFO */}
        <div className="mt-10 grid items-start gap-6 lg:grid-cols-12 lg:gap-8">
          <div className="mk-card relative overflow-hidden p-6 sm:p-8 lg:col-span-7">
            <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-primary via-primary to-secondary" />
            <h2 className="text-xl font-bold tracking-[-0.015em] sm:text-2xl">Send us a message</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">Takes about a minute. We reply within one working day.</p>
            <div className="mt-6">
              <ContactFormClient />
            </div>
          </div>

          <aside className="space-y-6 lg:col-span-5">
            <div className="mk-card overflow-hidden">
              <h2 className="px-6 pb-2 pt-6 text-[11px] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
                Or reach us directly
              </h2>
              <ul className="divide-y divide-border/70">
                {methods.map((m) => (
                  <li key={m.label}>
                    <a
                      href={m.href}
                      {...(m.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      className="group flex items-center gap-4 px-6 py-4 transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
                    >
                      <span className="mk-icon">
                        <m.icon className="size-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[12px] font-semibold text-muted-foreground">{m.label}</span>
                        <span className="block break-all text-[15px] font-bold text-foreground group-hover:text-primary">{m.value}</span>
                        <span className="mt-0.5 block text-[12px] text-muted-foreground">{m.hint}</span>
                      </span>
                      <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>

            <div className="mk-card p-6">
              <div className="flex items-start gap-4">
                <span className="mk-icon">
                  <MapPin className="size-[18px]" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-bold">Registered address</h2>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                    {CONTACT.addressLine1},<br />
                    {CONTACT.addressLine2},<br />
                    {CONTACT.addressCity}, {CONTACT.addressState} {CONTACT.addressPostal}
                  </p>
                  <a
                    href={CONTACT.mapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline"
                  >
                    View on Google Maps <ArrowUpRight className="size-3.5" />
                  </a>
                </div>
              </div>
            </div>
          </aside>
        </div>

      </div>

      <ResourcesGrid />

      <div className="container relative mx-auto max-w-6xl px-4 md:px-6">
        {/* INTRO + BRIEF CHECKLIST */}
        <section className="mt-20 grid gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-6">
            <p className="mk-eyebrow">Before you write</p>
            <h2 className="mk-title mt-4">How most families start the conversation</h2>
            <div className="mt-6 space-y-5">
              {contactIntroParagraphs.map((para, idx) => (
                <p key={idx} className="mk-intro">{para}</p>
              ))}
            </div>
          </div>
          <div className="mk-card self-start p-6 sm:p-8 lg:col-span-6">
            <div className="flex items-center gap-3">
              <span className="mk-icon">
                <BookOpenCheck className="size-[18px]" />
              </span>
              <h3 className="text-lg font-bold tracking-[-0.01em]">What to include for a useful first reply</h3>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              None of this is mandatory. Share what you are comfortable with and we will ask if something important is missing.
            </p>
            <ul className="mt-5 divide-y divide-border/60 border-t border-border/60">
              {contactBriefChecklist.map((item) => (
                <li key={item} className="flex gap-3 py-3.5">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                  <p className="text-sm leading-relaxed text-foreground/85">{item}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* RESPONSE CHANNELS */}
        <section className="mt-20">
          <p className="mk-eyebrow">Choose a channel</p>
          <h2 className="mk-title mt-4 max-w-3xl">Email, phone or WhatsApp: what each one is best for</h2>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {contactResponseChannels.map((channel) => (
              <article key={channel.title} className="mk-card mk-card-hover flex h-full flex-col p-6">
                <h3 className="text-lg font-bold">{channel.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{channel.body}</p>
                <p className="mt-auto flex items-center gap-2 border-t border-border/70 pt-4 text-[13px] font-semibold text-primary">
                  <Clock className="size-3.5 shrink-0" /> {channel.expectation}
                </p>
              </article>
            ))}
          </div>
        </section>

        {/* AFTER MESSAGE STEPS */}
        <section className="mt-20">
          <p className="mk-eyebrow">After you send</p>
          <h2 className="mk-title mt-4 max-w-3xl">What happens after you send a message</h2>
          <ol className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {contactAfterMessageSteps.map((step, idx) => (
              <li key={step.title} className="mk-card relative p-6">
                <span className="grid size-9 place-items-center rounded-full bg-primary font-mono text-sm font-bold text-primary-foreground">
                  {idx + 1}
                </span>
                <h3 className="mt-4 text-base font-bold">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* REASSURANCES + FAQ */}
        <section className="mt-20 grid gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-5">
            <p className="mk-eyebrow">Your details</p>
            <h2 className="mk-title mt-4">How we handle your message</h2>
            <ul className="mt-6 space-y-4">
              {contactReassurances.map((line) => (
                <li key={line} className="flex gap-3 text-[15px] leading-relaxed text-muted-foreground">
                  <Shield className="mt-1 size-4 shrink-0 text-primary" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="lg:col-span-7">
            <h2 className="text-2xl font-bold tracking-[-0.02em] sm:text-3xl">Questions parents ask before writing</h2>
            <div className="mk-card mt-6 divide-y divide-border/70 overflow-hidden">
              {contactFaqs.map((faq) => (
                <details key={faq.question} className="group">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-5 py-4 text-[15px] font-semibold text-foreground transition-colors hover:bg-accent/40 sm:px-6 [&::-webkit-details-marker]:hidden">
                    {faq.question}
                    <ChevronDown className="mt-0.5 size-4 shrink-0 text-primary transition-transform duration-200 group-open:rotate-180" />
                  </summary>
                  <p className="px-5 pb-5 text-sm leading-relaxed text-muted-foreground sm:px-6">{faq.answer}</p>
                </details>
              ))}
            </div>
            <SchoolDisclaimer />
          </div>
        </section>

        {/* FINAL CTA */}
        <section className="mt-20">
          <div className="relative overflow-hidden rounded-[2rem] bg-primary px-6 py-12 text-center text-primary-foreground shadow-[0_40px_80px_-40px_rgba(28,71,168,0.7)] md:px-12 md:py-14">
            <div aria-hidden className="mk-playcard-navy pointer-events-none absolute inset-0" />
            <div className="relative">
              <h2 className="text-3xl font-bold tracking-[-0.025em] md:text-4xl">Prefer to look around first?</h2>
              <p className="mx-auto mt-3 max-w-xl text-base leading-relaxed text-white/80">
                Browse tutors by programme and subject, then message us when you are ready.
              </p>
              <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Link
                  href="/ib-tutors/"
                  className="group inline-flex h-13 w-full max-w-xs items-center justify-center rounded-xl bg-white px-7 py-3.5 text-base font-bold text-primary transition-all hover:-translate-y-px hover:shadow-[0_14px_30px_-12px_rgba(0,0,0,0.45)] sm:w-auto"
                >
                  Explore IB tutors
                  <ArrowRight className="ml-2 size-5 transition-transform group-hover:translate-x-0.5" />
                </Link>
                <Link
                  href="/igcse-pages/"
                  className="inline-flex w-full max-w-xs items-center justify-center rounded-xl border border-white/25 px-7 py-3.5 text-base font-bold text-white transition-colors hover:bg-white/10 sm:w-auto"
                >
                  Explore IGCSE tutors
                </Link>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
