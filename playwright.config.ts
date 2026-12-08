import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { config as loadEnv } from 'dotenv';

import { checkTestDatabase, offLimitsDatabaseUrls } from './scripts/test-db/guard';

// Admin E2E signs its own session from ADMIN_SESSION_SECRET, so the local .env
// must be loaded before the setup project runs.
loadEnv({ path: path.join(__dirname, '.env') });
loadEnv({ path: path.join(__dirname, '.env.local'), override: true });

/**
 * TEST_DATABASE_URL: run the sweep against a disposable database rather than
 * whatever `.env` points at, which on a developer machine is production — the
 * reason most specs stop short of writing anything.
 *
 * Refused outright if it could be production (scripts/test-db/guard.ts). The
 * runner's own DATABASE_URL, which a spec that seeds rows reads, is switched to
 * it, and the `webServer` below starts Next on it. Build the database first:
 * `npx tsx scripts/test-db/prepare.ts`.
 */
const TEST_DATABASE_URL = (() => {
  if (!process.env.TEST_DATABASE_URL?.trim()) return null;
  const verdict = checkTestDatabase(process.env.TEST_DATABASE_URL, offLimitsDatabaseUrls(__dirname));
  if (!verdict.ok) throw new Error(verdict.reason);
  return verdict.url;
})();
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

const ADMIN_STATE = path.join(__dirname, 'e2e', '.auth', 'admin.json');
// The tutor session is issued by the Express backend, so unlike the admin one
// it cannot be signed locally — e2e/tutor-auth.setup.ts logs in through the
// real form and writes this file.
const TUTOR_STATE = path.join(__dirname, 'e2e', '.auth', 'tutor.json');
const STUDENT_STATE = path.join(__dirname, 'e2e', '.auth', 'student.json');
// Next falls back to 3001 when 3000 is held by a stale lock, so the port is not
// something the suite can assume.
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // The local dev server occasionally drops under a sustained sweep; one retry
  // distinguishes a transient ERR_CONNECTION_REFUSED from a real failure.
  // 2 locally as well as in CI. `next dev` has a memory guard that restarts
  // the server mid-sweep ("Server is approaching the used memory threshold"),
  // and the restart takes ~40s. With a single retry both attempts can land
  // inside that window, so a restarting server reads as a broken page.
  retries: 2,
  // next dev compiles routes on demand and serialises them, so extra workers
  // only queue behind the compiler and blow navigation budgets.
  workers: process.env.CI ? 1 : 2,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  // The admin sweep covers ~190 cases; the dev server compiles each route once.
  timeout: 180_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    navigationTimeout: 120_000,
    actionTimeout: 20_000,
  },
  projects: [
    // Named explicitly rather than matching every *.setup.ts. As a catch-all it
    // also picked up the tutor sign-in, which needs the Express backend on
    // :4000 — so running the admin suite alone would fail in a setup project
    // and take `warm` and `admin` down with it as unmet dependencies.
    { name: 'setup', testMatch: /admin-auth\.setup\.ts/ },
    // Compiles every admin route once, AFTER auth and BEFORE the timed specs.
    // Kept a project of its own rather than a second *.setup.ts so the order
    // is explicit: as a sibling setup file it raced the sign-in and the two
    // competed for the dev server's single compiler.
    {
      name: 'warm',
      testMatch: /.*\.warmup\.ts/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'admin',
      // `sse-stream` is named by the Phase 7 plan and does not start with
      // `admin-`, but it drives `/admin/conversations` and every call in it
      // needs the signed-in state. Left to the `public` project it would run
      // without auth, every navigation would land on the login redirect, and
      // the suite would report the stream as broken when it is the test that
      // is misconfigured.
      testMatch: /(admin-.*|sse-stream)\.spec\.ts/,
      dependencies: ['warm'],
      use: { ...devices['Desktop Chrome'], storageState: ADMIN_STATE },
    },
    { name: 'tutor-setup', testMatch: /tutor-auth\.setup\.ts/ },
    {
      name: 'tutor',
      testMatch: /tutor-.*\.spec\.ts/,
      // The Studio runs in its own project below: it needs fake media devices
      // and granted camera/microphone permissions, and handing those to the
      // whole tutor sweep would mean every dashboard spec launches a browser
      // pretending to own a webcam.
      testIgnore: /tutor-studio\.spec\.ts/,
      dependencies: ['tutor-setup'],
      // No `warm` sibling: the tutor sweep is ten routes, not 190, and each
      // test navigates once, so the cold compile is paid inside the test's own
      // (generous) budget instead of in a separate project.
      use: { ...devices['Desktop Chrome'], storageState: TUTOR_STATE },
    },
    /**
     * The classroom. Its own project, because it is the only surface that
     * needs real media.
     *
     * `--use-fake-device-for-media-stream` gives Chrome a synthetic camera and
     * microphone, so `getUserMedia` resolves instead of hanging on a device
     * that does not exist in CI. `--use-fake-ui-for-media-stream` auto-accepts
     * the permission prompt, which is modal and would otherwise block every
     * subsequent Playwright command.
     *
     * `--auto-select-desktop-capture-source` answers the screen-share picker,
     * which is a NATIVE dialog Playwright cannot click. Without it,
     * `setScreenShareEnabled(true)` never resolves and the share test hangs
     * until the timeout rather than failing with a reason.
     */
    {
      name: 'studio',
      // `studio.spec.ts` joins here too: it is the two-party sweep, and it
      // needs the fake camera, the auto-accepted permission prompt and the
      // answered screen-share picker just as much as the tutor-only one does.
      // It opens its own second context from the saved STUDENT state, so it
      // depends on both setups.
      testMatch: /(tutor-studio|studio)\.spec\.ts/,
      dependencies: ['tutor-setup', 'student-setup'],
      use: {
        ...devices['Desktop Chrome'],
        storageState: TUTOR_STATE,
        permissions: ['camera', 'microphone'],
        launchOptions: {
          args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            '--auto-select-desktop-capture-source=Entire screen',
          ],
        },
      },
    },
    { name: 'student-setup', testMatch: /student-auth\.setup\.ts/ },
    {
      name: 'student',
      // `student-noindex` is deliberately NOT here. It asserts what a SIGNED
      // OUT request receives, which is the request a crawler actually makes,
      // so it belongs in `public` with no session at all. Running it with a
      // session would test the one case nobody is worried about.
      testMatch: /student-(?!noindex|auth)[a-z-]*\.spec\.ts/,
      dependencies: ['student-setup'],
      // No `warm` sibling, for the same reason the tutor project has none:
      // six routes, each navigated once, so the cold compile is paid inside
      // each test's own generous budget rather than in a separate project.
      use: { ...devices['Desktop Chrome'], storageState: STUDENT_STATE },
    },
    {
      name: 'public',
      // Tutor specs are excluded for the same reason sse-stream is: left here
      // they would run without a session, every navigation would land on the
      // login redirect, and the suite would report the dashboard as broken.
      testIgnore: [
        /admin-.*\.spec\.ts/,
        /tutor-.*\.spec\.ts/,
        // The two-party classroom sweep. It needs fake media devices and two
        // saved sessions; run without them every navigation lands on the
        // login redirect and the suite reports the Studio as broken.
        // Anchored on a path separator, not `^`: Playwright matches the FULL
        // file path, so `/^studio\.spec\.ts$/` never matched and this spec ran
        // here too, signed out.
        /(^|[\\/])studio\.spec\.ts$/,
        // The authed student specs only. `student-noindex` is left in on
        // purpose: it must run WITHOUT a session, because that is the request
        // a crawler makes and the one the directive has to survive.
        /student-(?!noindex)[a-z-]*\.spec\.ts/,
        /sse-stream\.spec\.ts/,
        /.*\.setup\.ts/,
        /.*\.warmup\.ts/,
      ],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // No `webServer` block by default, deliberately.
  //
  // It probed http://localhost:3000 — the root marketing page, which is slow to
  // compile on this tree — to decide whether a server was already up. When that
  // probe was slow it concluded there was none, span its own `npm run dev`,
  // collided with the running one, and then killed the whole process group on
  // teardown. That took the developer's dev server down six times during the
  // Phase 0 sweep and looked like a crash under load.
  //
  // Start the server yourself before running these:  npm run dev
  //
  // The one exception is a test-database run, where a server already on the
  // port is the danger: it was started on whatever `.env` says. So locally
  // this always starts its own (and stops, saying the port is taken, rather
  // than reuse one). CI reuses the job's server, which that job started on the
  // test database. The probe is the login page, not the slow root.
  ...(TEST_DATABASE_URL
    ? {
        webServer: {
          command: `npm run dev -- -p ${new URL(BASE_URL).port || '3000'}`,
          url: `${BASE_URL}/admin/login/`,
          reuseExistingServer: !!process.env.CI,
          timeout: 600_000,
          env: { DATABASE_URL: TEST_DATABASE_URL },
        },
      }
    : {}),
});
