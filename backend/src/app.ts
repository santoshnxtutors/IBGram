import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { buildCorsOptions } from "./config/cors";
import { logger } from "./config/logger";
import { errorMiddleware } from "./middleware/error.middleware";
import { notFoundMiddleware } from "./middleware/not-found.middleware";
import { requestIdMiddleware } from "./middleware/request-id.middleware";
import { sessionAuthMiddleware } from "./modules/auth/session.middleware";
import { healthRoutes } from "./routes/health.routes";
import { apiRoutes } from "./routes";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  // Requests arrive via nginx -> Next.js on the same box, and nginx writes the visitor's address
  // into X-Forwarded-For (behind Cloudflare, its real_ip block makes that the visitor rather than
  // Cloudflare). Trusting loopback hops makes req.ip that address, so the auth rate limit is per
  // visitor instead of site-wide. Loopback rather than a hop count of 1: this server listens on
  // every interface, and `1` would believe an X-Forwarded-For sent straight to port 4000.
  app.set("trust proxy", "loopback");
  app.use(requestIdMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.requestId ?? "",
      // Live session tokens otherwise land in the PM2 logs, and from there in failed-deploy CI output.
      redact: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
      // The session check behind every signed-in page and the health probe were most of the lines,
      // on the disk Postgres writes to. A failing /me still shows in the Next.js log, as the
      // AuthUnavailableError its server-side session check throws.
      autoLogging: { ignore: (req) => ["/health", "/api/auth/me"].includes(req.url?.split("?")[0] ?? "") },
    }),
  );
  app.use(helmet());
  app.use(cors(buildCorsOptions()));
  // No compression(): every caller is Next.js over loopback, whose fetch inflated each body as
  // soon as this single thread had spent the CPU to gzip it. Next.js or nginx compresses for browsers.
  app.use(cookieParser());
  // JSON only. A form-encoded parser let a cross-site <form> POST log a browser into an
  // attacker's account (login CSRF); no client posts forms here.
  app.use(express.json({ limit: "1mb" }));
  app.use(sessionAuthMiddleware);

  app.use("/health", healthRoutes);
  app.use("/api", apiRoutes);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

export const app = createApp();
