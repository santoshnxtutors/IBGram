"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, MessageCircleQuestion } from "lucide-react";
import { DEFAULT_FAQ_LOCATION, defaultHomeFaqs } from "./home-faqs";

export interface FAQSectionProps {
  location?: {
    country: string;
    cities?: string;
  };
  items?: Array<{
    question: string;
    answer: string;
  }>;
}

export function FAQSection({ location = DEFAULT_FAQ_LOCATION, items }: FAQSectionProps) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  const toggleFaq = (idx: number) => {
    setOpenIdx(openIdx === idx ? null : idx);
  };

  const faqs = items?.length ? items : defaultHomeFaqs(location);

  return (
    <section id="faq" className="py-12 md:py-16 relative overflow-hidden bg-background scroll-mt-24">
      <div className="container mx-auto px-4 md:px-6 relative z-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-10 gap-6">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <MessageCircleQuestion className="size-5 text-secondary" />
              <span className="text-amber-800 font-black uppercase tracking-[0.2em] text-[11px]">Support and information</span>
            </div>
            <h2 className="text-3xl md:text-5xl font-black tracking-tight text-foreground">
              Questions parents usually ask
            </h2>
          </div>

          <Link
            href="/contact-us/"
            className="px-6 py-2.5 rounded-full border border-border hover:border-primary/40 bg-card text-sm font-bold text-foreground transition-all duration-300 w-fit"
          >
            Talk to an academic advisor
          </Link>
        </div>

        <div className="grid md:grid-cols-2 gap-x-8 gap-y-4">
          {faqs.map((faq, idx) => {
            const isOpen = openIdx === idx;

            return (
              <div key={faq.question} className="h-fit">
                <button
                  type="button"
                  onClick={() => toggleFaq(idx)}
                  aria-expanded={isOpen}
                  className={`w-full text-left cursor-pointer rounded-2xl border transition-all duration-300 overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    isOpen
                      ? "bg-card border-primary/30 shadow-lg"
                      : "bg-card border-border hover:border-primary/30 hover:bg-primary/5"
                  }`}
                >
                  <div className="p-4 md:p-5 flex items-center justify-between gap-4">
                    <h3 className={`font-semibold text-sm md:text-base transition-colors duration-300 ${isOpen ? "text-primary" : "text-foreground/90"}`}>
                      {faq.question}
                    </h3>
                    <span className={`p-1 rounded-full transition-colors duration-300 ${isOpen ? "bg-primary/20" : "bg-muted"}`}>
                      <ChevronDown
                        className={`size-4 transition-transform duration-300 ${isOpen ? "rotate-180 text-primary" : "text-muted-foreground"}`}
                      />
                    </span>
                  </div>

                  {/* Always in the HTML, hidden until opened: the answer the page's FAQPage
                      schema declares has to be on the page for a crawler, not only after a click. */}
                  <div
                    hidden={!isOpen}
                    className="px-4 md:px-5 pb-5 text-sm md:text-base text-muted-foreground leading-relaxed border-t border-border pt-3"
                  >
                    {faq.answer}
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
