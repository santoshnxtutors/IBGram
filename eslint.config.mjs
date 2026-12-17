import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // Every build and dev output directory, not just ".next". These are
    // generated: locally they held 4,448 of the repo's 4,448 lint errors
    // (mostly `.next-*/types/routes.d.ts`), which drowned every real finding
    // and made `npm run lint` — the exact command CI runs — useless as a
    // signal. CI never saw them because it builds from a fresh checkout, so
    // the noise was local-only and invisible in the one place it was checked.
    ".next-*/**",
    // Playwright's generated HTML report bundles minified vendor JS, which
    // produced 185 errors from code nobody wrote. Generated, gitignored, and
    // regenerated on every run.
    "playwright-report/**",
    "test-results/**",
    "out/**",
    "build/**",
    "backend/dist/**",
    "backend/node_modules/**",
    "shared/dist/**",
    "shared/node_modules/**",
    "authentication/dist/**",
    "authentication/node_modules/**",
    "scripts/seo-batch/**",
    // Throwaway one-off audit scripts — not shipped, not worth linting.
    "scripts/_tmp/**",
    "tmp/**",
    "next-env.d.ts",
    // pdf.js's own minified worker, copied in before dev and build (copy-excalidraw-fonts.mjs).
    "public/pdfjs/**",
  ]),

  /**
   * `.cjs` is CommonJS, and `require()` is how CommonJS imports.
   *
   * `@typescript-eslint/no-require-imports` is right for the `.ts`/`.tsx` that
   * becomes the app — an accidental `require` there defeats bundling and tree
   * shaking. It is simply wrong for a file whose extension declares it a
   * CommonJS module: these are standalone operational scripts run with plain
   * `node`, and the alternative to `require` in them is not `import`, it is
   * renaming the file and changing how it is run.
   */
  {
    files: ["**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
]);

export default eslintConfig;
