// The Studio board's fonts, served from our own origin.
//
// Excalidraw fetches its fonts from esm.sh unless `EXCALIDRAW_ASSET_PATH` says
// otherwise, and our CSP was `font-src 'self'`, so every font was blocked and
// board text fell back to a system face. `Board.tsx` and `BoardStill.tsx` point
// the path at /excalidraw/; this puts the files there, from the installed
// package, before every `npm run dev` and `npm run build` (14 MB, not committed).
import { cpSync, existsSync } from "node:fs";

const from = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
if (existsSync(from)) cpSync(from, "public/excalidraw/fonts", { recursive: true });
else console.warn(`[excalidraw-fonts] ${from} is missing: the board will fall back to system fonts.`);

// pdf.js, which turns an imported PDF into pages on the board, at /pdfjs/: its
// worker, and what the worker loads as it draws a page (character maps, the
// standard fonts, image decoders, colour profiles). The legacy build, which
// also runs in browsers a few versions old. The worker is saved with a .js
// name on purpose: some servers send no JavaScript type for .mjs, and a module
// worker refuses a script without one.
const pdfjs = "node_modules/pdfjs-dist";
if (existsSync(`${pdfjs}/legacy/build/pdf.worker.min.mjs`)) {
  cpSync(`${pdfjs}/legacy/build/pdf.worker.min.mjs`, "public/pdfjs/pdf.worker.min.js");
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    if (existsSync(`${pdfjs}/${folder}`)) cpSync(`${pdfjs}/${folder}`, `public/pdfjs/${folder}`, { recursive: true });
  }
} else console.warn(`[pdfjs] ${pdfjs} is missing: a PDF cannot be imported onto the board.`);
