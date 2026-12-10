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
