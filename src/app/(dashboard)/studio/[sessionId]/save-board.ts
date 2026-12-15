import { type BoardElement, SNAPSHOT_INTERVAL_MS, boardSignature, compact, forSnapshot } from "@/lib/studio/board";
import type { PageTag } from "@/lib/studio/pages";

/**
 * The browser's half of keeping the board; `board/route.ts` is the server's.
 *
 * A route rather than a server action. Next runs a tab's actions one at a time
 * and refuses a body past 1 MB, so a full page of handwriting (1,044 KB as
 * Excalidraw writes it) was never saved at all, and a large one held the
 * chat, the hands and the polls behind it while it uploaded.
 */

/** The most a request may carry if it is to outlive its page; the browser refuses more. */
const KEEPALIVE_BYTES = 60_000;

type Save = {
  sessionId: string;
  page: string;
  /** The row this page is already kept in, if it has one. */
  still?: string;
  elements: readonly BoardElement[];
  /** The last save before the page goes away: End class, a closed tab, another page opened. */
  final: boolean;
};

/**
 * Send one page. Resolves with the row it was kept in, or the status that
 * refused it.
 *
 * Small boards go as they are, with nothing awaited before `fetch`, because a
 * closing tab runs no further than that. Larger ones are zipped first, to a
 * fifth of the size: the tutor's voice shares this upload.
 */
export async function saveBoard({ sessionId, page, still, elements, final }: Save): Promise<{ still: string } | { status: number }> {
  const bytes = new TextEncoder().encode(JSON.stringify(elements.map(compact)));
  const small = bytes.byteLength <= KEEPALIVE_BYTES;
  const zipped =
    small || typeof CompressionStream === "undefined"
      ? null
      : await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const query = new URLSearchParams({ page, ...(still ? { still } : {}), ...(final ? { final: "1" } : {}) });
  const response = await fetch(`/studio/${sessionId}/board/?${query}`, {
    method: "POST",
    body: zipped ?? bytes,
    keepalive: final && small,
  });
  if (!response.ok) return { status: response.status };
  return (await response.json()) as { still: string };
}

/** A page the server has kept, in the order the rail showed them. */
export type KeptPage = { pageId: string; tag: PageTag; still?: string };

async function read<T>(sessionId: string, query: string): Promise<T | null> {
  try {
    const response = await fetch(`/studio/${sessionId}/board/${query}`);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/** The pages this class has used so far, without what is on them. */
export async function keptPages(sessionId: string): Promise<KeptPage[]> {
  return (await read<{ pages: KeptPage[] }>(sessionId, ""))?.pages ?? [];
}

/** What is on one of them, as last saved; null when it cannot be read. */
export async function keptElements(sessionId: string, still: string): Promise<unknown> {
  return (await read<{ elements: unknown }>(sessionId, `?still=${encodeURIComponent(still)}`))?.elements ?? null;
}

/**
 * Keeps every page of the tutor's board, one save at a time.
 *
 * Each page has its own row on the server, named back to us when it is first
 * kept. A page counts as saved only once the server says so; a refused or
 * dropped save is tried again whether or not anything more is drawn, and a
 * page the tutor has since left is tried again as that page.
 */
export function boardSaver({
  sessionId,
  elementsOf,
  onTooFull,
  onSend,
}: {
  sessionId: string;
  /** A page's strokes as they are now, deleted ones included. */
  elementsOf: (page: string) => readonly BoardElement[];
  /** The server will not take a page this large. Said, because silence here loses the page. */
  onTooFull: () => void;
  /** A save is going to the server: the board times the next one from here. */
  onSend?: () => void;
}) {
  const stills = new Map<string, string>();
  const unsaved = new Set<string>();
  /** The page and board last kept. A page turned back to is saved again, so the newest still is the page being looked at. */
  let last = "";
  let queue: Promise<void> = Promise.resolve();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const run = async (page: string, final: boolean) => {
    const elements = elementsOf(page);
    const signature = `${page}|${boardSignature(elements)}`;
    unsaved.delete(page);
    // Never drawn on, or nothing new. A page rubbed out still holds its deleted strokes, so it is saved as empty.
    if (elements.length === 0 || signature === last) return;

    onSend?.();
    const kept = await saveBoard({
      sessionId,
      page,
      still: stills.get(page),
      elements: forSnapshot(elements),
      final,
    }).catch(() => ({ status: 0 }));
    if ("still" in kept) {
      stills.set(page, kept.still);
      last = signature;
      return;
    }
    if (kept.status === 413) {
      // As large the next time, so it is not tried again until the page changes.
      last = signature;
      onTooFull();
      return;
    }
    // The row is gone: an operator erased the board. What is drawn next gets a row of its own.
    if (kept.status === 409) stills.delete(page);
    unsaved.add(page);
    if (stopped) return;
    retry ??= setTimeout(() => {
      retry = undefined;
      for (const waiting of unsaved) void save(waiting);
    }, SNAPSHOT_INTERVAL_MS);
  };

  const save = (page: string, final = false): Promise<void> => {
    queue = queue.then(() => run(page, final)).catch(() => undefined);
    return queue;
  };

  return {
    save,
    /** Everything, now: the open page and any that were refused. For End class, which closes the door on saves. */
    async flush(open: string): Promise<void> {
      const all = () => Promise.all([...new Set([...unsaved, open])].map((page) => save(page, true)));
      await all();
      if (unsaved.size === 0) return;
      // Refused for coming within a second of the last one: once more.
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await all();
    },
    /** A page the server already keeps: go on saving it into its own row. */
    adopt(page: string, still: string): void {
      if (!stills.has(page)) stills.set(page, still);
    },
    stop(): void {
      stopped = true;
      clearTimeout(retry);
    },
  };
}
