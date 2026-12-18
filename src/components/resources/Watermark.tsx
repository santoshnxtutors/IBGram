import { studentCode, TILE, watermarkDate, watermarkTile } from "@/lib/resources/watermark";

/**
 * The paid-screen identity watermark: name · IBGram code · date, faint and
 * sparse across the whole screen, above the content and never in the way
 * (no pointer events, not selectable, not read by screen readers). Printed
 * pages keep it. See `src/lib/resources/watermark.ts`.
 */
export function Watermark({ userId, name, org, at }: { userId: string; name: string | null; org?: string | null; at?: Date }) {
  const tile = watermarkTile({ name: name ?? "IBGram student", code: studentCode(userId), date: watermarkDate(at), org });
  return (
    <div
      aria-hidden
      data-ibg-watermark=""
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483000,
        pointerEvents: "none",
        userSelect: "none",
        opacity: 0.06,
        backgroundImage: tile,
        backgroundRepeat: "repeat",
        backgroundSize: `${TILE.width}px ${TILE.height}px`,
        backgroundPosition: "-120px -60px",
        printColorAdjust: "exact",
        WebkitPrintColorAdjust: "exact",
      }}
    />
  );
}
