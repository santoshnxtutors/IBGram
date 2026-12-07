import { parseParagraph, type Paragraph } from "@/lib/studio/iaee";

/**
 * `IaEeDocument.body` as plain text for the between-lessons editor, and back.
 *
 * The body is either plain text (a document started from the roster) or the
 * Studio's JSON shape — `{ setId, title, paragraphs, checklist }`, paragraphs
 * carrying `version` / `versionNonce` so peers converge. Editing a Studio
 * document as text must not flatten that: paragraphs are matched by position,
 * an unchanged one is kept as it was, a changed one gets `version + 1`, new
 * text becomes new paragraphs and removed ones are soft-deleted (a peer still
 * holding them would otherwise resurrect them). Setting and checklist pass
 * through untouched.
 *
 * Pure: ids and nonces are injected.
 */

type StudioBody = { paragraphs: Paragraph[] } & Record<string, unknown>;

export const MAX_IAEE_TEXT = 200_000;

function studioBody(body: string): StudioBody | null {
  if (!body.trimStart().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { paragraphs?: unknown }).paragraphs)) return null;
    const paragraphs = ((parsed as { paragraphs: unknown[] }).paragraphs)
      .map(parseParagraph)
      .filter((p): p is Paragraph => p !== null);
    return { ...(parsed as Record<string, unknown>), paragraphs };
  } catch {
    return null;
  }
}

/** What the editor shows. */
export function documentText(body: string): string {
  const doc = studioBody(body);
  if (!doc) return body;
  return doc.paragraphs
    .filter((p) => !p.deleted)
    .map((p) => p.text)
    .join("\n\n");
}

/** The body to store after the editor saved `text` over `previous`. */
export function nextBody(previous: string, text: string, fresh: () => { id: string; nonce: number }): string {
  const doc = studioBody(previous);
  if (!doc) return text;

  const chunks = text
    .split(/\n\s*\n/)
    .map((chunk) => chunk.replace(/\s+$/, ""))
    .filter((chunk) => chunk.trim().length > 0);
  const live = doc.paragraphs.filter((p) => !p.deleted);
  const gone = doc.paragraphs.filter((p) => p.deleted);

  const paragraphs: Paragraph[] = [];
  chunks.forEach((chunk, index) => {
    const old = live[index];
    if (old && old.text === chunk) paragraphs.push(old);
    else if (old) paragraphs.push({ ...old, text: chunk, version: old.version + 1, versionNonce: fresh().nonce });
    else {
      const made = fresh();
      paragraphs.push({ id: made.id, version: 1, versionNonce: made.nonce, text: chunk, criterion: null });
    }
  });
  for (const old of live.slice(chunks.length)) {
    paragraphs.push({ ...old, deleted: true, version: old.version + 1, versionNonce: fresh().nonce });
  }

  return JSON.stringify({ ...doc, paragraphs: [...paragraphs, ...gone] });
}
