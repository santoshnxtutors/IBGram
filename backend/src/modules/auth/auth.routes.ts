import { Router } from "express";
import rateLimit from "express-rate-limit";
import { changePasswordValidator, loginValidator, publicRegisterValidator, requestPasswordResetValidator, resetPasswordValidator } from "@ibgram/shared";
import { requireAuth } from "@ibgram/authentication";
import { getEnv } from "../../config/env";
import { registerRateLimit, signupGuard } from "./signup-guard";
import { validate } from "../../middleware/validate.middleware";
import {
  changePasswordController,
  googleCallbackController,
  googleStartController,
  loginController,
  logoutController,
  meController,
  requestPasswordResetController,
  resetPasswordController,
  registerController,
  setPasswordController,
} from "./auth.controller";

const env = getEnv();

export const authRoutes = Router();

/**
 * A limiter per route, each with its own count per IP. One shared counter let five reset
 * requests use up the sign-in budget of everybody behind the same school or carrier address.
 *
 * The sign-in routes count failures only: a class of thirty signing in at the start of a
 * lesson is not an attack. The reset routes count every request, because a reset request
 * always answers 202 and counting failures there would count nothing.
 */
function authRateLimit({ failuresOnly = false } = {}) {
  return rateLimit({
    windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    limit: env.AUTH_RATE_LIMIT_MAX,
    skipSuccessfulRequests: failuresOnly,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      data: null,
      error: {
        code: "RATE_LIMITED",
        message: "Too many authentication attempts. Please try again later.",
      },
      requestId: "",
    },
  });
}

// Registration gets its own, much tighter limit plus the honeypot/captcha guard. It used to
// share the login limit of 10 per 15 minutes, which allowed ~960 signups a day from one IP -
// how 16 bot accounts were created in a single day on 23 Oct 2026.
authRoutes.post("/register", registerRateLimit, validate({ body: publicRegisterValidator }), signupGuard, registerController);
authRoutes.post("/login", authRateLimit({ failuresOnly: true }), validate({ body: loginValidator }), loginController);
authRoutes.post("/logout", requireAuth(), logoutController);
authRoutes.get("/me", requireAuth(), meController);
authRoutes.get("/google", authRateLimit({ failuresOnly: true }), googleStartController);
authRoutes.get("/google/callback", googleCallbackController);
// Failures only, like sign-in: each wrong current password is a guess a stolen session gets for free otherwise.
authRoutes.post("/change-password", authRateLimit({ failuresOnly: true }), requireAuth(), validate({ body: changePasswordValidator }), changePasswordController);
authRoutes.post("/set-password", authRateLimit(), requireAuth(), setPasswordController);
authRoutes.post("/request-password-reset", authRateLimit(), validate({ body: requestPasswordResetValidator }), requestPasswordResetController);
authRoutes.post("/reset-password", authRateLimit(), validate({ body: resetPasswordValidator }), resetPasswordController);
