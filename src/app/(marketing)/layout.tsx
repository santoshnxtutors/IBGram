import { DeferredHeader } from "@/components/layout/DeferredHeader";
import { Footer } from "@/components/layout/Footer";
// The 8 KB list, NOT `@/lib/country-seo` — that index imports all 52 country
// modules (4 MB of page prose) and this layout runs on every marketing route,
// so /login was compiling the whole corpus to render a footer.
import { COUNTRY_FOOTER_LINKS } from "@/lib/country-seo/footer-links";
import { MarketingDeferredWidgets } from "@/components/layout/MarketingDeferredWidgets";

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col min-h-screen">
      <DeferredHeader />
      <main className="flex-1">{children}</main>
      <Footer countries={COUNTRY_FOOTER_LINKS} />
      <MarketingDeferredWidgets />
    </div>
  );
}
