/**
 * Does the configured AI key actually work?
 *
 * One real request, because "the key is set" and "the key works" are different
 * claims and only the second one matters. The model name in `.env` was being
 * ignored in favour of a hardcoded `"gpt-5.2"` that does not exist, and no
 * amount of reading configuration would have revealed that — only a call does.
 *
 * It hits the SAME endpoint the page generator uses (`/v1/responses`), not the
 * older chat-completions one, because an endpoint that rejects the configured
 * model is exactly the failure worth catching here.
 *
 * The prompt deliberately carries NO project, customer or personal data. This
 * is a connectivity check, and a check that leaks business content to a third
 * party to prove connectivity has done more harm than the check was worth. The
 * key is never printed, not even in part.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/ai-check.ts
 */
import { config } from "dotenv";

config();

async function main() {
  const { aiConfigSummary, aiEnabled, aiKey, aiModel } = await import("@/lib/ai/config");

  const summary = aiConfigSummary();
  console.log("\n=== AI CONFIGURATION ===\n");
  console.log("  provider       " + summary.provider);
  console.log("  model          " + summary.model);
  console.log("  key present    " + (summary.keyPresent ? "yes" : "NO"));
  console.log("  reply enabled  " + summary.replyEnabled);

  if (!aiEnabled()) {
    console.log("\n  Not enabled - no call attempted.\n");
    process.exitCode = 1;
    return;
  }

  console.log("\n=== LIVE CALL ===\n");
  const started = Date.now();

  let response: Response;
  try {
    response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiKey() ?? ""}`,
      },
      body: JSON.stringify({
        model: aiModel(),
        input: [{ role: "user", content: "Reply with the single word: OK" }],
      }),
      // A hung request must not hang the check.
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    console.log("  FAILED to reach the API: " + (error instanceof Error ? error.message : error));
    console.log("");
    process.exitCode = 1;
    return;
  }

  const ms = Date.now() - started;

  if (!response.ok) {
    const body = await response.text();
    console.log("  HTTP " + response.status + " after " + ms + "ms");
    // The body may name the model or the quota problem, which is the useful
    // part. It does not contain the key.
    console.log("  " + body.slice(0, 500));
    console.log("");
    process.exitCode = 1;
    return;
  }

  const payload = (await response.json()) as {
    model?: string;
    output?: Array<{ content?: Array<{ text?: string }> }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const text =
    payload.output?.flatMap((o) => o.content ?? []).map((c) => c.text ?? "").join("").trim() || "(no text)";

  console.log("  HTTP 200 in " + ms + "ms");
  console.log("  model returned : " + (payload.model ?? "(not reported)"));
  console.log("  reply          : " + text.slice(0, 120));
  console.log(
    "  tokens         : " +
      (payload.usage?.input_tokens ?? "?") +
      " in, " +
      (payload.usage?.output_tokens ?? "?") +
      " out",
  );

  const asked = aiModel();
  const got = payload.model ?? "";
  if (got && !got.startsWith(asked.split("-20")[0] ?? asked)) {
    console.log("\n  NOTE: asked for '" + asked + "' but the API answered as '" + got + "'.");
  }

  console.log("\n  The configured key and model both work.\n");
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
