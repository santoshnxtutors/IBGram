"use client";

import { useId, useState } from "react";
import { Check, Copy, Download, ExternalLink, MessageCircle } from "lucide-react";

import { Panel, tutorButton } from "@/components/tutor";
import { Field, tutorField } from "@/components/tutor/chrome";

/**
 * The tutor's review collection kit: a public link plus a QR code to show in
 * class, on a poster or over a screen share. Submitted reviews wait for the IB
 * Gram team to publish them.
 *
 * No title of its own: the reviews page puts it under a `Section` label, and a
 * titled card beneath a section label is the boxed-in look the tutor surface
 * retired.
 *
 * ponytail: the QR bitmap comes from goqr.me rather than a bundled encoder —
 * swap in a `qrcode` dependency if the link must work with no network.
 */
const qrSrc = (url: string, size: number) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=12&data=${encodeURIComponent(url)}`;

/** The public site, not window.location: a shared link must never say localhost. */
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");

export function ReviewShare({ slug, displayName }: { slug: string; displayName: string }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const url = `${SITE}/review/${slug}`;
  const message = `Hi! If my sessions helped you, please leave a short review for me on IB Gram — it takes a minute: ${url}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked (http, or an older browser): the input below is selectable.
    }
  };

  // Cross-origin downloads ignore the `download` attribute, so fetch the PNG first.
  const downloadQr = async () => {
    try {
      const res = await fetch(qrSrc(url, 1000));
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = `ibgram-reviews-${slug}.png`;
      a.click();
      URL.revokeObjectURL(href);
    } catch {
      window.open(qrSrc(url, 1000), "_blank", "noopener");
    }
  };

  return (
    <Panel>
      <div className="flex flex-col gap-6 p-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 space-y-4">
          <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
            Share your link or let a student scan the QR. Every review is checked by the IB Gram team before it goes
            live on your profile.
          </p>

          <Field id={id} label="Your review link">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id={id}
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                {...tutorField("ac-num min-w-0 flex-1")}
              />
              <button type="button" onClick={copy} {...tutorButton("primary", "min-h-11 shrink-0")}>
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </Field>

          <div className="flex flex-wrap gap-2">
            <a
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              target="_blank"
              rel="noopener noreferrer"
              {...tutorButton("ghost")}
            >
              <MessageCircle className="size-4" /> Send on WhatsApp
            </a>
            <a href={url} target="_blank" rel="noopener noreferrer" {...tutorButton("ghost")}>
              <ExternalLink className="size-4" /> Preview the form
            </a>
          </div>

          <ol
            className="space-y-1.5 rounded-[var(--ac-radius-sm)] p-4 text-[length:var(--ac-text-sm)]"
            style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
          >
            <li>
              <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>1.</span> Send the link after a good
              session, while it is fresh.
            </li>
            <li>
              <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>2.</span> Or show the QR at the end of
              class — one scan opens the form.
            </li>
            <li>
              <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>3.</span> Reviews show as{" "}
              <em>Pending</em> here until our team publishes them.
            </li>
          </ol>
        </div>

        <div
          className="flex shrink-0 flex-col items-center gap-3 rounded-[var(--ac-radius-sm)] border p-4 lg:w-56"
          style={{ borderColor: "var(--ac-line)" }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrSrc(url, 400)}
            alt={`QR code linking to the review form for ${displayName}`}
            width={176}
            height={176}
            className="size-44"
          />
          <button type="button" onClick={downloadQr} {...tutorButton("ghost", "w-full")}>
            <Download className="size-4" /> Download QR
          </button>
          <p className="text-center text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Print it, or drop it into your slides.
          </p>
        </div>
      </div>
    </Panel>
  );
}
