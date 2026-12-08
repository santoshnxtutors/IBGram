import "server-only";

import { Worker } from "node:worker_threads";

/**
 * Run somebody's regular expression without letting it hang the server.
 *
 * A JavaScript regex cannot be interrupted: `(a+)+$` against forty a's and a b
 * holds the thread until it finishes, and on the app's main thread that is
 * every request on the box waiting. So the match runs on a worker, and a timer
 * terminates the worker — `terminate()` stops a thread mid-regex, which nothing
 * on the main thread can. The static checks in `app-log.ts` refuse the obvious
 * shapes with a sentence first; this is what holds when one slips past them.
 */

export const REGEX_TIMEOUT_MS = 2000;

const SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const pattern = new RegExp(workerData.pattern, "i");
const hits = [];
for (let index = 0; index < workerData.texts.length; index += 1) {
  if (pattern.test(workerData.texts[index])) hits.push(index);
}
parentPort.postMessage(hits);
`;

export type RegexRun = { ok: true; hits: number[] } | { ok: false; reason: string };

/** Indexes of the texts the pattern matches (case-insensitive), or why there are none. */
export function regexMatchIndexes(
  pattern: string,
  texts: readonly string[],
  timeoutMs: number = REGEX_TIMEOUT_MS,
): Promise<RegexRun> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(SOURCE, {
        eval: true,
        workerData: { pattern, texts },
        // A pattern that allocates instead of looping is stopped by the heap, not the clock.
        resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
      });
    } catch (error) {
      resolve({ ok: false, reason: `The search could not start: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }

    let settled = false;
    function finish(result: RegexRun) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      resolve(result);
    }

    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          reason: `The search ran for ${timeoutMs / 1000} seconds and was stopped. Make the pattern more specific — anchor it, or search for a fixed piece of the line.`,
        }),
      timeoutMs,
    );

    worker.once("message", (hits: unknown) =>
      finish(
        Array.isArray(hits) && hits.every((hit) => Number.isInteger(hit))
          ? { ok: true, hits: hits as number[] }
          : { ok: false, reason: "The search returned an unexpected answer." },
      ),
    );
    worker.once("error", (error: Error) => finish({ ok: false, reason: `The search failed: ${error.message}` }));
    worker.once("exit", (code: number) =>
      finish({ ok: false, reason: `The search stopped (exit ${code}) before it finished.` }),
    );
  });
}
