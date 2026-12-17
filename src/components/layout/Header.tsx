"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MapPin, ChevronDown, ChevronRight, Menu, UserCircle, X, LogOut, LayoutDashboard, Library } from "lucide-react";
import { dashboardPathForUser } from "@/lib/auth/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCurrentUser, logoutCurrentUser } from "@/lib/auth/useCurrentUser";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LocalizationModal, readSavedCityLabel } from "./LocalizationModal";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { JoinAsTutorButton } from "./JoinAsTutorButton";
import { useEffect, useState } from "react";

const PROGRAMS = [
  { name: "Primary Years (PYP)", slug: "pyp" },
  { name: "Middle Years (MYP)", slug: "myp" },
  { name: "Diploma (DP)", slug: "dp" },
  { name: "Career-related (CP)", slug: "cp" },
];

const COURSE_GROUPS = [
  { name: "IB Mathematics", slug: "mathematics" },
  { name: "IB Sciences", slug: "sciences" },
  { name: "IB Individuals & Societies", slug: "individuals-and-societies" },
  { name: "IB English", slug: "english" },
  { name: "IB Language", slug: "language" },
  { name: "IB Arts", slug: "arts" },
];

// The site owner asked to keep these controls rather than delete them.
// Theme switcher: hidden (the site uses one fixed theme). Account/login menu: shown.
const SHOW_THEME_SWITCHER = false;
const SHOW_ACCOUNT_CONTROLS = true;

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const isIgcse = pathname?.startsWith('/igcse');
  const { user } = useCurrentUser();
  const displayName = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.email || "";
  const initial = displayName.trim().charAt(0).toUpperCase() || "?";
  // Google photo when the account has one (falls back to the initial if it fails to load),
  // otherwise a gradient initial. Green dot = signed in.
  const [photoFailed, setPhotoFailed] = useState(false);
  const avatar = (size: string, dot = false) => (
    <span className="relative block shrink-0 leading-none">
      {user?.avatarUrl && !photoFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={user.avatarUrl}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setPhotoFailed(true)}
          className={`block ${size} rounded-full object-cover shadow-md`}
        />
      ) : (
        <span className={`grid ${size} place-items-center rounded-full bg-linear-to-br from-primary via-primary to-sky-500 font-extrabold tracking-tight text-white shadow-md shadow-primary/30`}>
          {initial}
        </span>
      )}
      {dot && <span className="absolute bottom-0 right-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-background" />}
    </span>
  );

  const handleLogout = async () => {
    await logoutCurrentUser();
    // Hard navigation so the gated dashboard layout + server state fully reset.
    window.location.href = "/";
  };

  const [locationLabel, setLocationLabel] = useState<{ country: string; city: string } | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  useEffect(() => {
    let frameId = 0;

    const updateScrolledState = () => {
      frameId = 0;
      const nextScrolled = window.scrollY > 20;
      setScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));
    };

    const onScroll = () => {
      if (frameId === 0) {
        frameId = requestAnimationFrame(updateScrolledState);
      }
    };

    updateScrolledState();
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      if (frameId) {
        cancelAnimationFrame(frameId);
      }
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setIsMobileMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [isMobileMenuOpen]);

  useEffect(() => {
    const load = () => {
      // Any detected or typed city, e.g. "New Delhi" or "Munich".
      const city = readSavedCityLabel();
      setLocationLabel(city ? { country: localStorage.getItem("ibgram_country") ?? "", city } : null);
    };
    load();
    window.addEventListener("ibgram_location_updated", load);
    return () => window.removeEventListener("ibgram_location_updated", load);
  }, []);

  return (
    <>
    <header className={`sticky top-0 z-50 w-full transition-all duration-300 ${
      scrolled 
        ? "border-b border-primary/20 bg-background/95 md:bg-background/60 md:backdrop-blur-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)]" 
        : "border-b border-border/40 bg-background/95 md:bg-background/80 md:backdrop-blur-md"
    }`}>
      <div className="container mx-auto flex h-14 items-center justify-between px-4 md:h-16 md:px-6">
        
        {/* Left: Logo & Location (desktop) */}
        <div className="flex items-center">
          <Link href="/" prefetch={false} className="flex items-center gap-1">
            <span className="text-2xl font-bold tracking-tight text-primary">
              <span className="text-secondary">IB</span>Gram
            </span>
          </Link>

          {/* Curriculum Switcher for Small Screens (Mobile/Tablet) */}
          <div className="lg:hidden ml-2 sm:ml-4">
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="IB curriculum switcher" className="flex h-8 items-center gap-1 rounded-full border border-primary/25 bg-accent px-3 text-[13px] font-bold text-primary transition-colors hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                <span>{isIgcse ? "IGCSE" : "IB"}</span> <ChevronDown className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-32 border-border bg-background mt-2">
                {isIgcse ? (
                  <DropdownMenuItem className="cursor-pointer hover:bg-muted text-amber-800" onClick={() => router.push('/')}>
                    <span className="w-full font-medium text-amber-800">IB</span>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem className="cursor-pointer hover:bg-muted text-amber-800" onClick={() => router.push('/igcse')}>
                    <span className="w-full font-medium text-amber-800">IGCSE</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="hidden md:flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer ml-6">
            <MapPin className="size-4 text-primary" />
            <LocalizationModal>
              <div className="flex items-center gap-1 focus:outline-none hover:text-foreground">
                <span className="font-semibold text-foreground">
                  {locationLabel ? locationLabel.city : "Select Location"}
                </span>
                <ChevronDown className="size-3" />
              </div>
            </LocalizationModal>
          </div>
        </div>

        {/* Center: Main Nav */}
        <nav aria-label="Main Navigation" className="hidden lg:flex items-center gap-6 text-[15px] font-semibold text-foreground/90">
          {/* Curriculum Switcher Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="IB curriculum switcher" className="flex items-center gap-1 rounded-full border border-primary/25 bg-accent px-3 py-1.5 text-sm font-bold text-primary transition-colors hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
              <span>{isIgcse ? "IGCSE" : "IB"}</span> <ChevronDown className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="w-40 border-border bg-background mt-2">
              {isIgcse ? (
                <DropdownMenuItem className="cursor-pointer hover:bg-muted text-amber-800" onClick={() => router.push('/')}>
                  <span className="w-full font-medium text-amber-800">IB</span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem className="cursor-pointer hover:bg-muted text-amber-800" onClick={() => router.push('/igcse')}>
                  <span className="w-full font-medium text-amber-800">IGCSE</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Programmes" className="flex items-center gap-1 hover:text-primary transition-colors focus:outline-none">
              Programmes <ChevronDown className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="w-52 border-border bg-background/95 backdrop-blur-xl mt-2 p-2 rounded-2xl shadow-2xl">
              <Link href="/programmes" prefetch={false} className="w-full">
                <DropdownMenuItem className="cursor-pointer rounded-xl py-1.5 px-4 font-bold text-primary hover:bg-primary/10 transition-all mb-1">
                  All Programmes Hub
                </DropdownMenuItem>
              </Link>
              <div className="h-px bg-border/40 my-1 mx-2" />
              {PROGRAMS.map(prog => (
                <Link href={`/programmes/${prog.slug}`} key={prog.slug} prefetch={false} className="w-full">
                  <DropdownMenuItem className="cursor-pointer rounded-xl py-2 px-4 font-bold text-foreground hover:bg-primary/10 hover:text-primary transition-all">
                    {prog.name}
                  </DropdownMenuItem>
                </Link>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Courses" className="flex items-center gap-1 hover:text-primary transition-colors focus:outline-none">
              Courses <ChevronDown className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="w-56 border-border bg-background/95 backdrop-blur-xl mt-2 p-2 rounded-2xl shadow-2xl">
              {COURSE_GROUPS.map(course => (
                <Link href={`/courses/${isIgcse ? 'igcse' : 'ib'}/${course.slug}`} key={course.slug} prefetch={false} className="w-full">
                  <DropdownMenuItem className="cursor-pointer rounded-xl py-2 px-4 font-bold text-foreground hover:bg-primary/10 hover:text-primary transition-all">
                    {course.name}
                  </DropdownMenuItem>
                </Link>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Link href="/tutors" prefetch={false} aria-label="Tutors" className="hover:text-primary transition-colors">
            Tutors
          </Link>
          <Link href="/resources/" prefetch={false} className="hover:text-primary transition-colors">
            Resources
          </Link>
          <Link href="/admissions" prefetch={false} aria-label="Admissions & Test Prep" className="hover:text-primary transition-colors">
            Admissions & Test Prep
          </Link>
        </nav>

        {/* Right: Join as tutor CTA */}
        <div className="hidden lg:flex items-center gap-4">
          {/* Signed-in users already have an account, so the join CTA is hidden for them. */}
          {!user && <JoinAsTutorButton />}
          {SHOW_THEME_SWITCHER && <ThemeSwitcher />}
          {/* Account / login menu, to the right of Join as tutor. Signed in: the user's initial. */}
          {SHOW_ACCOUNT_CONTROLS && <DropdownMenu>
            {user ? (
              <DropdownMenuTrigger
                aria-label={`Account menu for ${displayName}`}
                className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full ring-2 ring-primary/20 transition-all duration-200 hover:scale-105 hover:ring-primary/60 hover:shadow-lg hover:shadow-primary/20 focus:outline-none focus-visible:ring-primary"
              >
                {avatar("size-9 text-base", true)}
              </DropdownMenuTrigger>
            ) : (
              <DropdownMenuTrigger aria-label="User Account Options" className={buttonVariants({ variant: "ghost", size: "icon", className: "rounded-full text-foreground hover:bg-primary/10 hover:text-primary transition-all cursor-pointer" })}>
                <UserCircle className="size-8 transition-colors" />
              </DropdownMenuTrigger>
            )}
            <DropdownMenuContent align="end" className={`${user ? "w-60" : "w-48"} border-border bg-background/95 backdrop-blur-xl mt-2 p-2 rounded-[1.5rem] shadow-2xl transition-all`}>
              {user ? (
                <>
                  <div className="flex items-center gap-3 border-b border-border/60 px-3 pb-3 pt-2 mb-1">
                    {avatar("size-9 text-base")}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-foreground">{displayName}</p>
                      {user.firstName && <p className="truncate text-xs font-medium text-muted-foreground">{user.email}</p>}
                    </div>
                  </div>
                  <Link href={dashboardPathForUser(user)} prefetch={false} className="w-full">
                    <DropdownMenuItem className="cursor-pointer rounded-xl py-3 px-4 font-bold text-foreground hover:bg-muted hover:text-primary transition-all focus:bg-muted outline-none">
                      <LayoutDashboard className="mr-2 size-4" /> Dashboard
                    </DropdownMenuItem>
                  </Link>
                  {user.accountType !== "tutor" && (
                    <Link href="/student/resources/" prefetch={false} className="w-full">
                      <DropdownMenuItem className="cursor-pointer rounded-xl py-3 px-4 font-bold text-foreground hover:bg-muted hover:text-primary transition-all focus:bg-muted outline-none">
                        <Library className="mr-2 size-4" /> My resources
                      </DropdownMenuItem>
                    </Link>
                  )}
                  <DropdownMenuItem onClick={handleLogout} className="cursor-pointer rounded-xl py-3 px-4 font-bold text-foreground hover:bg-muted hover:text-destructive transition-all focus:bg-muted outline-none">
                    <LogOut className="mr-2 size-4" /> Log out
                  </DropdownMenuItem>
                </>
              ) : (
                <>
                  <Link href="/login" prefetch={false} aria-label="Login">
                    <DropdownMenuItem className="cursor-pointer rounded-xl py-3 px-4 font-bold text-foreground hover:bg-muted hover:text-primary transition-all focus:bg-muted outline-none">
                      Login
                    </DropdownMenuItem>
                  </Link>
                  <Link href="/signup" prefetch={false} aria-label="Sign up">
                    <DropdownMenuItem className="cursor-pointer rounded-xl py-3 px-4 font-bold text-foreground hover:bg-muted hover:text-primary transition-all focus:bg-muted outline-none">
                      Sign up
                    </DropdownMenuItem>
                  </Link>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>

        {/* Mobile Menu Toggle */}
        <div className="lg:hidden flex items-center gap-1.5">
          {/* Join CTA lives in the bar itself on small screens — buried in the
              drawer it was a tap away and invisible on first paint. */}
          {!user && <JoinAsTutorButton />}
          {SHOW_THEME_SWITCHER && <ThemeSwitcher />}
          <Button 
            variant="ghost" 
            size="icon" 
            aria-label="Toggle Mobile Menu"
            onClick={() => setIsMobileMenuOpen(true)}
            className="size-9"
          >
            <Menu className="size-6 text-foreground" />
          </Button>
        </div>
      </div>
    </header>

    {/* Mobile menu, rendered OUTSIDE the header to escape its stacking context. Middle scrolls;
        the account buttons stay pinned above the phone's safe area. */}
      {isMobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Site menu"
          className="fixed inset-0 z-[9999] flex h-dvh flex-col bg-background lg:hidden motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
        >
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-border/70 px-4">
            <Link href="/" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="text-2xl font-bold tracking-tight text-primary">
              <span className="text-secondary">IB</span>Gram
            </Link>
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => setIsMobileMenuOpen(false)}
              className="grid size-10 place-items-center rounded-full border border-border bg-card text-foreground transition-colors hover:bg-accent"
            >
              <X className="size-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-5">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/60 p-1" role="group" aria-label="Curriculum">
              {[{ label: "IB", href: "/", active: !isIgcse }, { label: "IGCSE", href: "/igcse/", active: !!isIgcse }].map((c) => (
                <Link
                  key={c.label}
                  href={c.href}
                  prefetch={false}
                  aria-current={c.active ? "page" : undefined}
                  onClick={() => setIsMobileMenuOpen(false)}
                  className={`flex h-10 items-center justify-center rounded-lg text-sm font-bold transition-colors ${
                    c.active ? "bg-card text-primary shadow-[0_1px_3px_rgba(11,21,48,0.12)]" : "text-foreground/60 hover:text-foreground"
                  }`}
                >
                  {c.label}
                </Link>
              ))}
            </div>

            <div className="mt-3 flex h-12 items-center gap-2 rounded-xl border border-border bg-card px-4 text-[15px]">
              <MapPin className="size-4 shrink-0 text-primary" />
              <LocalizationModal>
                <div className="flex flex-1 items-center justify-between gap-1 focus:outline-none">
                  <span className="truncate font-semibold text-foreground/85">
                    {locationLabel ? locationLabel.city : "Select location"}
                  </span>
                  <ChevronDown className="size-4 text-muted-foreground" />
                </div>
              </LocalizationModal>
            </div>

            <nav aria-label="Mobile navigation" className="mt-5 divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">
              <details className="group">
                <summary className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  Programmes
                  <ChevronDown className="size-5 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <div className="grid gap-0.5 px-2 pb-3">
                  <Link href="/programmes" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-11 items-center rounded-lg px-3 text-[15px] font-medium text-foreground/75 transition-colors hover:bg-accent hover:text-primary active:bg-accent font-semibold text-primary">
                    All programmes
                  </Link>
                  {PROGRAMS.map(prog => (
                    <Link key={prog.slug} href={`/programmes/${prog.slug}`} prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-11 items-center rounded-lg px-3 text-[15px] font-medium text-foreground/75 transition-colors hover:bg-accent hover:text-primary active:bg-accent">
                      {prog.name}
                    </Link>
                  ))}
                </div>
              </details>

              <details className="group">
                <summary className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  Courses
                  <ChevronDown className="size-5 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <div className="grid gap-0.5 px-2 pb-3">
                  {COURSE_GROUPS.map(course => (
                    <Link key={course.slug} href={`/courses/${isIgcse ? 'igcse' : 'ib'}/${course.slug}`} prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-11 items-center rounded-lg px-3 text-[15px] font-medium text-foreground/75 transition-colors hover:bg-accent hover:text-primary active:bg-accent">
                      {course.name}
                    </Link>
                  ))}
                </div>
              </details>

              <Link href="/tutors" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent">
                Tutors
                <ChevronRight className="size-5 text-muted-foreground" />
              </Link>
              <Link href="/resources/" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent">
                Resources
                <ChevronRight className="size-5 text-muted-foreground" />
              </Link>
              <Link href="/admissions" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent">
                Admissions &amp; Test Prep
                <ChevronRight className="size-5 text-muted-foreground" />
              </Link>
              <Link href="/contact-us/" prefetch={false} onClick={() => setIsMobileMenuOpen(false)} className="flex h-14 w-full items-center justify-between gap-3 px-4 text-[16px] font-semibold text-foreground transition-colors hover:bg-accent/50 active:bg-accent">
                Contact us
                <ChevronRight className="size-5 text-muted-foreground" />
              </Link>
            </nav>

            {SHOW_ACCOUNT_CONTROLS && user && (
              <div className="mt-5 flex items-center gap-3 rounded-2xl border border-border bg-card p-4">
                {avatar("size-11 text-lg")}
                <div className="min-w-0">
                  <p className="truncate font-bold text-foreground">{displayName}</p>
                  {user.firstName && <p className="truncate text-sm text-muted-foreground">{user.email}</p>}
                </div>
              </div>
            )}
          </div>

          {SHOW_ACCOUNT_CONTROLS && (
            <div className="shrink-0 border-t border-border/70 bg-background px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {user ? (
                <div className="grid grid-cols-2 gap-3">
                  <Link
                    href={dashboardPathForUser(user)}
                    prefetch={false}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-base font-bold text-primary-foreground transition-colors hover:bg-primary/90"
                  >
                    <LayoutDashboard className="size-4" /> Dashboard
                  </Link>
                  <button
                    type="button"
                    onClick={() => { setIsMobileMenuOpen(false); handleLogout(); }}
                    className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-base font-bold text-foreground transition-colors hover:bg-accent"
                  >
                    <LogOut className="size-4" /> Log out
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <Link
                    href="/login"
                    prefetch={false}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="flex h-12 items-center justify-center rounded-xl border border-border bg-card text-base font-bold text-foreground transition-colors hover:bg-accent"
                  >
                    Login
                  </Link>
                  <Link
                    href="/signup"
                    prefetch={false}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="flex h-12 items-center justify-center rounded-xl bg-primary text-base font-bold text-primary-foreground shadow-[0_10px_24px_-12px_rgba(28,71,168,0.6)] transition-colors hover:bg-primary/95"
                  >
                    Sign up
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
