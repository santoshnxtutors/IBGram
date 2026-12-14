"use client";

import { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { igcseFaqs } from "../content";

export function IGCSEFaqs() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <section className="bg-background py-14 md:py-20" id="igcse-faqs">
      <div className="mk-container relative z-10">
        <div className="mb-12 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="mk-eyebrow mb-4">IGCSE FAQs</p>
            <h2 className="mk-title">
              Questions IGCSE families usually ask
            </h2>
          </div>
          <Link
            href="/contact-us/"
            className="inline-flex h-11 w-fit items-center rounded-xl border border-border bg-card px-5 text-sm font-bold text-foreground shadow-[0_1px_2px_rgba(11,21,48,0.05)] transition-all hover:border-primary/40 hover:text-primary"
          >
            Talk to an academic advisor
          </Link>
        </div>

        <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
          {igcseFaqs.map((faq, index) => {
            const isOpen = openIndex === index;

            return (
              <div key={faq.question} className="h-fit">
                <button
                  type="button"
                  onClick={() => setOpenIndex(isOpen ? null : index)}
                  aria-expanded={isOpen}
                  className={`w-full overflow-hidden rounded-2xl border text-left transition-all duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    isOpen
                      ? "border-primary/30 bg-card shadow-[0_18px_40px_-20px_rgba(28,71,168,0.3)]"
                      : "border-border bg-card hover:border-primary/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-4 p-4 md:p-5">
                    <h3 className={`text-sm font-semibold transition-colors md:text-base ${isOpen ? "text-primary" : "text-foreground/90"}`}>
                      {faq.question}
                    </h3>
                    <span className={`rounded-full p-1 transition-colors ${isOpen ? "bg-primary/20" : "bg-muted"}`}>
                      <ChevronDown className={`size-4 transition-transform duration-300 ${isOpen ? "rotate-180 text-primary" : "text-muted-foreground"}`} />
                    </span>
                  </div>

                  <AnimatePresence>
                    {isOpen ? (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: "easeInOut" }}
                      >
                        <div className="border-t border-border px-4 pb-5 pt-3 text-sm leading-relaxed text-muted-foreground md:px-5 md:text-base">
                          {faq.answer}
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

