import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Check, CircleCheck, Clock, Link2Off, ShieldCheck } from "lucide-react";

import "@/components/student/theme.css";

import { PayLinkCheckout } from "@/components/resources/PayLinkCheckout";
import { payLinkPage } from "@/lib/resources/pay-links";
import { currencyOptions, offeredPricesFor } from "@/lib/resources/pricing";
import { accessSpan } from "@/lib/resources/offer";
import { kindLabelOf } from "@/lib/resources/types";

/**
 * A student's pay link, opened by a parent (or anyone they sent it to). No
 * account and no sign-in: it names the student and the course, shows the
 * price and the public summary, and takes the payment for the student's
 * account. Nothing of the paid content is on this page.
 */

export const dynamic = "force-dynamic";
// The token is the only key to this page: never index it, never leak it in a Referer.
export const metadata: Metadata = { title: "Pay for a course", robots: { index: false, follow: false }, referrer: "no-referrer" };

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="student-ui min-h-screen bg-[#f4f7fb] text-[#0b1530]">
      <header className="border-b border-[#e3eaf3] bg-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-5">
          <span className="flex items-center gap-2 font-extrabold tracking-[-0.02em]">
            <span className="grid size-7 place-items-center rounded-lg bg-[#0f2350] text-[13px] text-white">IB</span>
            IBGram
          </span>
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#41506b]">
            <ShieldCheck aria-hidden className="size-4 text-[#1f9d55]" />
            Secure payment
          </span>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-5 py-8">{children}</main>
    </div>
  );
}

function Notice({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="mx-auto mt-6 w-full max-w-lg rounded-2xl border border-[#e3eaf3] bg-white p-8 text-center shadow-[0_1px_2px_rgba(11,21,48,.04)]">
      <div className="mx-auto grid size-12 place-items-center rounded-full bg-[#edf2fb]">{icon}</div>
      <h1 className="mt-4 text-xl font-extrabold">{title}</h1>
      <div className="mt-2 text-[15px] leading-relaxed text-[#41506b]">{children}</div>
    </section>
  );
}

export default async function PayLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const page = await payLinkPage(token).catch(() => null);

  if (!page) {
    return (
      <Shell>
        <Notice icon={<Link2Off aria-hidden className="size-6 text-[#a32020]" />} title="This pay link does not work">
          It may be mistyped. Ask whoever sent it to send it again.
        </Notice>
      </Shell>
    );
  }
  const course = page.product?.title.split(":")[0] ?? "this course";

  // From the link itself, never from the address: a paid link is closed by the payment.
  if (page.status === "paid") {
    return (
      <Shell>
        <Notice icon={<CircleCheck aria-hidden className="size-6 text-[#1f9d55]" />} title="Paid. Thank you">
          <p>
            {course} is open on {page.student}&rsquo;s account now. The receipt is on its way to your email.
          </p>
          <p className="mt-2 text-[13px] text-[#5b6b86]">You can close this page.</p>
        </Notice>
      </Shell>
    );
  }
  if (page.status === "covered") {
    return (
      <Shell>
        <Notice icon={<CircleCheck aria-hidden className="size-6 text-[#1f9d55]" />} title="Nothing to pay">
          {page.student} already has {course}, so there is nothing to pay on this link.
        </Notice>
      </Shell>
    );
  }
  if (page.status !== "open" || !page.product) {
    const why =
      page.status === "expired"
        ? `This link stopped working on ${page.until}.`
        : page.status === "cancelled"
          ? `${page.student} cancelled this link.`
          : "This course is not on sale right now.";
    return (
      <Shell>
        <Notice icon={<Clock aria-hidden className="size-6 text-[#7a3a06]" />} title="This pay link is closed">
          {why} Ask {page.student} to make a new one from their IBGram dashboard. Nothing was charged.
        </Notice>
      </Shell>
    );
  }

  const product = page.product;
  // Priced like everything else: US dollars, converted into the payer's own currency where we can charge in it.
  const [prices, options] = await Promise.all([offeredPricesFor([product]), currencyOptions()]);
  const points = (product.details.highlights?.length ? product.details.highlights : product.details.outline ?? []).slice(0, 6);

  return (
    <Shell>
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <section>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5b6b86]">
            {page.parentName ? `For ${page.parentName} · ` : ""}A request from {page.student}
          </p>
          <h1 className="mt-2 text-[2rem] font-extrabold leading-tight tracking-[-0.03em] sm:text-[2.4rem]">
            {page.student} is asking you to pay for {course}
          </h1>
          <p className="mt-3 text-[16px] leading-relaxed text-[#41506b]">{product.summary}</p>

          {page.message && (
            <blockquote className="mt-5 rounded-xl border-l-4 border-[#1c47a8] bg-white px-4 py-3 text-[15px] italic text-[#1f2a44]">
              &ldquo;{page.message}&rdquo;
              <span className="mt-1 block text-[13px] font-semibold not-italic text-[#5b6b86]">{page.student}</span>
            </blockquote>
          )}

          <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              { k: "What it is", v: kindLabelOf(product) },
              { k: "Access", v: accessSpan(product).replace(/^until /, "Until ") },
              { k: "Opens", v: `Instantly, on ${page.student}'s account` },
            ].map((f) => (
              <div key={f.k} className="rounded-xl border border-[#e3eaf3] bg-white px-4 py-3">
                <dt className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#5b6b86]">{f.k}</dt>
                <dd className="mt-1 text-[14px] font-bold">{f.v}</dd>
              </div>
            ))}
          </dl>

          {points.length > 0 && (
            <ul className="mt-6 grid gap-2.5 sm:grid-cols-2">
              {points.map((line) => (
                <li key={line} className="flex gap-2.5 text-[15px] text-[#1f2a44]">
                  <Check aria-hidden className="mt-0.5 size-5 shrink-0 text-[#1c47a8]" />
                  {line}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-8 rounded-xl border border-[#e3eaf3] bg-white px-4 py-4 text-[13.5px] leading-relaxed text-[#41506b]">
            <p className="font-bold text-[#0b1530]">Why am I seeing this?</p>
            <p className="mt-1">
              {page.student} made this private link on IBGram and sent it to you. If you do not know them, close this page: nothing is charged unless
              you pay. The link works until {page.until} and can be paid once.
            </p>
          </div>
          <p className="mt-4 text-xs text-[#5b6b86]">
            Original questions written for IBGram, aligned to the IB curriculum. IB Gram is not affiliated with or endorsed by the International
            Baccalaureate Organization.
          </p>
        </section>

        <aside className="lg:sticky lg:top-6" aria-label="Pay">
          <PayLinkCheckout token={token} student={page.student} prices={prices[product.slug] ?? {}} options={options} />
        </aside>
      </div>
    </Shell>
  );
}
