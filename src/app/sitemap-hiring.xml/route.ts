import { getSitemapSection, renderUrlset } from "@/lib/seo/sitemap-index";

export const revalidate = 3600;
export const dynamic = "force-static";

export async function GET(): Promise<Response> {
  const entries = await getSitemapSection("hiring");
  return new Response(renderUrlset(entries), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
