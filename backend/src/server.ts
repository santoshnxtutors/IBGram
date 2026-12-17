import { createApp } from "./app";
import { getEnv } from "./config/env";
import { logger } from "./config/logger";

const env = getEnv();
const app = createApp();

// Loopback only: nginx and the Next app are the only callers, and the backend
// trusts X-Forwarded-For from loopback, so an open port would let anyone forge it.
const server = app.listen(env.BACKEND_PORT, "127.0.0.1", () => {
  logger.info({ port: env.BACKEND_PORT, url: env.BACKEND_URL }, "IBGram backend listening");
});

function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, "Shutting down backend");
  server.close(() => {
    logger.info("Backend stopped");
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
