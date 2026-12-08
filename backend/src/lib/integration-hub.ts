/**
 * The integrations hub (`/admin/integrations`), as the backend reads it.
 *
 * The web app's rules, so both processes use the same account: a row that is
 * switched off counts as absent, and the row is used only when it holds every
 * required field (`storedFields` in src/lib/integrations/runtime.ts). It never
 * throws — no key, no row, a blob this key cannot open, a database that did not
 * answer: each means .env.
 *
 * The blob is read in the layout src/lib/integrations/crypto.ts writes —
 * version(1) | iv(12) | tag(16) | AES-256-GCM body — because this bundle
 * cannot import the web app's modules. Read only; nothing here writes one.
 */
import { createDecipheriv } from "node:crypto";
import { logger } from "../config/logger";
import { prisma } from "./prisma";

const warned = new Set<string>();

/** The row's config and secrets as one map of non-blank strings, or null: use .env. */
export async function hubFields(
  provider: string,
  required: readonly string[],
): Promise<Record<string, string> | null> {
  const raw = process.env.INTEGRATION_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) return null;

  try {
    const row = await prisma.integration.findUnique({
      where: { key: provider },
      select: { config: true, secretsEncrypted: true, status: true },
    });
    if (!row || row.status === "disabled" || !row.secretsEncrypted) return null;

    const blob = Buffer.from(row.secretsEncrypted);
    if (blob.length < 29 || blob[0] !== 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
    decipher.setAuthTag(blob.subarray(13, 29));
    const secrets: unknown = JSON.parse(
      Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]).toString("utf8"),
    );

    const fields: Record<string, string> = {};
    const merged = { ...(row.config as Record<string, unknown> | null), ...(secrets as Record<string, unknown>) };
    for (const [name, value] of Object.entries(merged)) {
      if (typeof value === "string" && value.trim()) fields[name] = value.trim();
    }
    return required.every((name) => fields[name]) ? fields : null;
  } catch (error) {
    if (!warned.has(provider)) {
      warned.add(provider);
      logger.warn({ err: error }, `the ${provider} integration row could not be read, so .env is in use`);
    }
    return null;
  }
}
