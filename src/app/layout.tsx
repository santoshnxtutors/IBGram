import type { Metadata } from "next";
import { IBM_Plex_Mono, Inter, Plus_Jakarta_Sans } from "next/font/google";
import Script from "next/script";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  display: "swap",
});

// Admin console + dashboards: Inter carries the UI and every number (tabular figures),
// IBM Plex Mono carries ids, refs and log lines. Plus Jakarta Sans stays the display face.
const inter = Inter({
  variable: "--font-ui",
  subsets: ["latin"],
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-data",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://www.ibgram.com"),
  title: {
    default: "IB & IGCSE Tutors — PYP to DP, Home & Online | IB Gram",
    template: "%s | IB Gram",
  },
  description: "Share the subject, level and schedule and get a shortlist of verified IB and IGCSE tutors for PYP, MYP, DP and Cambridge subjects. Home or online.",
  keywords: [
    "IB home tutor",
    "IB home tuition",
    "IB home tution",
    "best IB home tutor India",
    "IB tutor near me",
    "IB tutor agent India",
    "IB tutoring platform India",
    "IGCSE home tutor",
    "IGCSE home tuition",
    "best IGCSE tutor India",
    "IGCSE tutor near me",
    "IB Maths tutor",
    "IB Physics tutor",
    "IB Chemistry tutor",
    "IB Biology tutor",
    "IB Economics tutor",
    "IB English tutor",
    "IB Maths AA tutor",
    "IB Maths AI tutor",
    "IB DP tutor",
    "IB Diploma tutor",
    "IB IA help",
    "IB Extended Essay help",
    "IB TOK tutor",
    "IB PYP tutor",
    "IB MYP tutor",
    "IB CP tutor",
    "IGCSE Maths tutor",
    "IGCSE Physics tutor",
    "IGCSE Chemistry tutor",
    "IGCSE Biology tutor",
    "IGCSE English tutor",
    "Cambridge IGCSE tutor",
    "Edexcel IGCSE tutor",
    "IB tutor Gurugram",
    "IB tutor Gurgaon",
    "IB tutor Delhi",
    "IB tutor Noida",
    "IB tutor Mumbai",
    "IB tutor Bangalore",
    "IGCSE tutor Gurugram",
    "IGCSE tutor Delhi",
    "IGCSE tutor Noida",
    "online IB tutor India",
    "International Baccalaureate tutor India",
    "IB tutor in Gurgaon",
    "IB home tutor Gurgaon",
    "IGCSE tutor in Gurgaon",
    "IB tutor Golf Course Road",
    "IB home tutor DLF Phase 5",
    "IB tutor Sushant Lok",
    "IGCSE tutor Sohna Road Gurgaon",
    "IB Maths AA tutor Gurgaon",
    "IB Physics tutor Gurgaon",
    "best IB tutor in Gurgaon",
  ],
  icons: {
    icon: [
      { url: "/icon.png", type: "image/png", sizes: "96x96" },
      { url: "/favicon.ico", type: "image/x-icon", sizes: "any" },
    ],
    shortcut: ["/icon.png"],
    apple: [{ url: "/apple-icon.png", type: "image/png", sizes: "180x180" }],
  },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "https://www.ibgram.com",
    title: "IB Gram | IB and IGCSE Tutors for Home and Online Learning",
    description: "Find IB and IGCSE tutors for PYP, MYP, DP and core subjects with practical matching support for families.",
    siteName: "IB Gram",
    // The default share image for every route with no openGraph of its own (the homepage
    // included). A route that sets openGraph replaces this whole object, so it restates one.
    images: [{ url: "/images/ib-gram-city-og.png", alt: "IB Gram — IB and IGCSE tutors" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "IB Gram | IB and IGCSE Tutors for Home and Online Learning",
    description: "Tutor matching for IB and IGCSE families across home, online and hybrid learning.",
    images: ["/images/ib-gram-city-og.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${inter.variable} ${ibmPlexMono.variable} antialiased scroll-smooth`}
      data-scroll-behavior="smooth"
      style={{ backgroundColor: "#f7f9fc" }}
      suppressHydrationWarning
    >
      <head>
        <meta name="google-site-verification" content="K38SzTeTzCsJaMdzQ1-lbdwOsUokujPNs9GoCWfWtVU" />
        {/* Warm the TLS handshake for the tag scripts before they are requested.
            Lighthouse measured ~309ms of LCP sitting in connection setup. */}
        <link rel="preconnect" href="https://www.googletagmanager.com" />
        <link rel="dns-prefetch" href="https://www.googletagmanager.com" />
        <link rel="preconnect" href="https://www.google-analytics.com" />
        {/* lazyOnload, NOT afterInteractive. The two tag scripts are 313KB of
            third-party JS; afterInteractive runs them the instant hydration
            finishes, which is exactly when the page is trying to paint. On a
            throttled mobile CPU that pushed LCP render-delay to ~6.3s of a 7.0s
            LCP while total byte weight was only 793KB. lazyOnload waits for the
            window load event, so the tags no longer compete with first paint.
            GA4 pageviews and Ads conversions still fire — just after paint. */}
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=AW-18496960940"
          strategy="lazyOnload"
        />
        <Script id="google-analytics" strategy="lazyOnload">
          {`
            window.dataLayer = window.dataLayer || [];
            window.gtag = window.gtag || function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            (function () {
              // Never measured: the staff console (its URLs carry search terms and record ids);
              // anywhere a child signs in or sits a lesson (DPDP Act s.9(3): no tracking of
              // children, no advertising aimed at them); and the family links, whose path is a
              // live credential. No backslashes in here: this template literal would eat them.
              function hidden(path) {
                return ['/admin', '/student', '/parent', '/studio', '/family'].some(function (a) {
                  return path === a || path.indexOf(a + '/') === 0;
                });
              }
              if (hidden(location.pathname)) return;
              // A public page that moves into one of those areas without a reload (a signed-in
              // student following the dashboard link on /payment/) keeps both tags loaded, and
              // GA4 counts the history change as a page view: switch them off before the move,
              // for the rest of this page's life. Never stops the move itself.
              ['pushState', 'replaceState'].forEach(function (m) {
                var move = history[m];
                history[m] = function (state, title, url) {
                  try {
                    if (url != null && hidden(new URL(String(url), location.href).pathname)) {
                      window['ga-disable-G-G9S40JW4JJ'] = window['ga-disable-AW-18496960940'] = true;
                    }
                  } catch (e) {}
                  return move.apply(history, arguments);
                };
              });
              // A reset or console sign-in token, a review invitation (?t=), or an invoice's
              // order id in a URL is a live credential: GA and Ads get those URLs with it taken out.
              function scrub(href) {
                try {
                  var u = new URL(href), hit = /[#&]token=/.test(u.hash);
                  if (hit) u.hash = '';
                  ['token', 't', 'order_id'].forEach(function (k) { if (u.searchParams.has(k)) { u.searchParams.delete(k); hit = true; } });
                  // A family invite or consent link is the referrer of whatever the guardian opens next.
                  var seg = u.pathname.split('/');
                  if (seg[1] === 'family' && (seg[2] === 'accept' || seg[2] === 'consent') && seg[3]) {
                    u.pathname = '/family/' + seg[2] + '/';
                    hit = true;
                  }
                  return hit ? u.href : null;
                } catch (e) { return null; }
              }
              var cfg = {}, loc = scrub(location.href), ref = document.referrer && scrub(document.referrer);
              if (loc) cfg.page_location = loc;
              if (ref) cfg.page_referrer = ref;
              gtag('config', 'G-G9S40JW4JJ', cfg);
              gtag('config', 'AW-18496960940', cfg);
            })();
          `}
        </Script>
        <link rel="icon" href="/icon.png" type="image/png" sizes="96x96" />
        {/* AI / LLM crawler discovery — https://llmstxt.org */}
        <link rel="llms" type="text/plain" href="/llms.txt" />
        <link rel="llms-full" type="text/plain" href="/llms-full.txt" />
        {/*
          Geographic SEO signals are per page, not site-wide.

          These four tags used to be hardcoded here as Gurugram (IN-HR, 28.4595;77.0266), which
          put "this page is in Haryana" on every URL on the site - including all 48 country
          landing pages, the 2,219 Mumbai pages and the /uae/ set, each of which emits its own
          correct location through the `other` field of its metadata. A page that declares two
          different locations tells a crawler nothing, and the wrong one came first.

          Pages that genuinely are about Gurugram set these themselves; everything else now
          simply omits them, which is the honest default for a service with no single location.
        */}
      </head>
      <body className="font-sans text-foreground bg-background">
        <a href="#main-content" className="sr-only focus:not-sr-only">
          Skip to main content
        </a>
        <main id="main-content" className="flex-1 flex flex-col min-h-screen">
          {children}
        </main>
      </body>
    </html>
  );
}
