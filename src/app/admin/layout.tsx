import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Admin | IB Gram",
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  // `admin-ui` scopes the IBGram Console palette and type system (see _ui/tokens.css).
  // Density lives on <html data-ac-density> so portalled overlays inherit it too.
  return (
    <div className="admin-ui contents">{children}</div>
  );
}
