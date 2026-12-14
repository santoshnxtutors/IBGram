"use client";

import { usePathname } from "next/navigation";
import { ChevronDown, X } from "lucide-react";
import { FormEvent, useState } from "react";

import { CONTACT } from "@/lib/contact";
import { WhatsAppIcon } from "@/components/icons/WhatsAppIcon";

const buildWhatsAppUrl = (message: string) => {
  try {
    const url = new URL(CONTACT.whatsappUrl);
    url.searchParams.set("text", message);
    return url.toString();
  } catch {
    return `https://wa.me/${CONTACT.whatsappDigits}?text=${encodeURIComponent(message)}`;
  }
};

export function WhatsAppFloatingWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const pathname = usePathname();

  // Hidden on checkout too: the pill sat over the Pay button and the form on small screens.
  if (pathname?.startsWith("/admissions") || pathname?.startsWith("/payment")) {
    return null;
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const formData = new FormData(event.currentTarget);
    const message = [
      "New IB Gram enquiry",
      `Name: ${formData.get("name") || ""}`,
      `Curriculum: ${formData.get("curriculum") || ""}`,
      `Mode: ${formData.get("mode") || ""}`,
      `Location: ${formData.get("location") || ""}`,
      `Message: ${formData.get("message") || ""}`,
    ].join("\n");

    window.open(buildWhatsAppUrl(message), "_blank", "noopener,noreferrer");
    setIsOpen(false);
  };

  return (
    <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-[110] sm:bottom-6 sm:right-6">
      {isOpen && (
        <div className="absolute bottom-[4rem] right-0 sm:bottom-[4.5rem] w-[calc(100vw-2rem)] max-h-[calc(100dvh-7rem)] max-w-[360px] overflow-y-auto overscroll-contain rounded-[1.25rem] border border-border bg-card text-card-foreground shadow-[0_24px_60px_-20px_rgba(11,21,48,0.45)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200">
          <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3.5">
            <div className="flex items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#25D366] text-white">
                <WhatsAppIcon className="size-5" />
              </span>
              <div>
                <p className="text-sm font-bold text-foreground">WhatsApp enquiry</p>
                <p className="text-xs text-muted-foreground">Your message opens in WhatsApp, ready to send.</p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close WhatsApp enquiry form"
              onClick={() => setIsOpen(false)}
              className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>

          <form className="space-y-4 p-4 sm:p-5" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="wa-name" className="mb-1.5 block text-[13px] font-semibold text-foreground/85">Name</label>
              <input id="wa-name" name="name" required autoComplete="name" placeholder="Student or parent name" className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-[#25D366] focus:ring-4 focus:ring-[#25D366]/15" />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="wa-curriculum" className="mb-1.5 block text-[13px] font-semibold text-foreground/85">Curriculum</label>
                <div className="relative">
                  <select id="wa-curriculum" name="curriculum" defaultValue="IB" className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-[#25D366] focus:ring-4 focus:ring-[#25D366]/15 cursor-pointer appearance-none pr-9">
                    {["IB", "IGCSE", "Both"].map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                </div>
              </div>
              <div>
                <label htmlFor="wa-mode" className="mb-1.5 block text-[13px] font-semibold text-foreground/85">Mode</label>
                <div className="relative">
                  <select id="wa-mode" name="mode" defaultValue="Online" className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-[#25D366] focus:ring-4 focus:ring-[#25D366]/15 cursor-pointer appearance-none pr-9">
                    {["Online", "Home Tuition", "Either"].map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="wa-location" className="mb-1.5 block text-[13px] font-semibold text-foreground/85">Location</label>
              <input id="wa-location" name="location" required autoComplete="address-level2" placeholder="City or area" className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-[#25D366] focus:ring-4 focus:ring-[#25D366]/15" />
            </div>

            <div>
              <label htmlFor="wa-message" className="mb-1.5 block text-[13px] font-semibold text-foreground/85">Message</label>
              <textarea
                id="wa-message"
                name="message"
                required
                rows={3}
                placeholder="Subject, level and what you need help with"
                className="h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 focus:border-[#25D366] focus:ring-4 focus:ring-[#25D366]/15 h-auto min-h-[5.5rem] resize-none py-2.5 leading-relaxed"
              />
            </div>

            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 text-[15px] font-bold text-[#06371d] transition-colors hover:bg-[#20bd5a] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#25D366]/30"
            >
              <WhatsAppIcon className="size-5" />
              Send query on WhatsApp
            </button>
          </form>
        </div>
      )}

      {/* Phone: a round green button. From 640px: a white pill with the label. */}
      <button
        type="button"
        aria-label={isOpen ? "Close WhatsApp enquiry form" : undefined}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        className={`group flex h-12 items-center justify-center rounded-full shadow-[0_12px_30px_-10px_rgba(11,21,48,0.45)] transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 sm:h-14 ${
          isOpen
            ? "w-12 bg-foreground text-background sm:w-14"
            : "gap-2.5 bg-foreground pl-1.5 pr-5 text-background ring-1 ring-white/10 sm:gap-3 sm:pl-2 sm:pr-6"
        }`}
      >
        {isOpen ? (
          <X className="size-6" />
        ) : (
          <>
            <span className="grid size-9 place-items-center rounded-full bg-[#25D366] text-white sm:size-10">
              <WhatsAppIcon className="size-5 sm:size-6" />
            </span>
            <span className="text-[15px] font-bold leading-none tracking-normal">Send query</span>
          </>
        )}
      </button>
    </div>
  );
}
