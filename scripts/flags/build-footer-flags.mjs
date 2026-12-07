// Rasterises the footer's country flags to 32x24 PNG: 2x the 16x12 box the
// footer draws them in, on every public page.
//
// The source SVGs carry full coats of arms for that 16-pixel chip: mx.svg is
// 156 KB, es.svg 49 KB, the 50 together 317 KB. As PNGs they are a few hundred
// bytes each. src/components/layout/__tests__/footer.test.tsx fails when a
// footer country has no PNG, so run this after regenerating
// src/lib/country-seo/footer-links.ts:
//
//   node scripts/flags/build-footer-flags.mjs
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const links = readFileSync(path.join(root, "src/lib/country-seo/footer-links.ts"), "utf8");
const codes = [...new Set([...links.matchAll(/"flagCode": "([a-z]{2})"/g)].map((match) => match[1]))];
const out = path.join(root, "public/images/Countryflag/32x24");
mkdirSync(out, { recursive: true });

for (const code of codes) {
  const svg = readFileSync(path.join(root, "public/images/Countryflag", `${code}.svg`));
  // Draw ~128px wide whatever the viewBox: some are 3x2 units, some 13440x6720.
  const viewBox = /viewBox="([^"]+)"/.exec(svg.toString("utf8"))?.[1].trim().split(/[\s,]+/) ?? [];
  const viewBoxWidth = Number(viewBox[2]) || 0;
  const density = viewBoxWidth ? Math.min(100_000, Math.max(1, (72 * 128) / viewBoxWidth)) : 72;
  await sharp(svg, { density })
    .resize(32, 24, { fit: "cover" })
    .png({ palette: true, compressionLevel: 9 })
    .toFile(path.join(out, `${code}.png`));
}

console.log(`${codes.length} flags -> ${path.relative(root, out)}`);
