import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { requireAuth } from "@ibgram/authentication";
import {
  createBookingController,
  getBookingController,
  listTutorsController,
  myBookingsController,
  myDemoRequestsController,
  updateBookingController,
} from "./bookings.controller";

export const tutorsRoutes = Router();
tutorsRoutes.get("/", requireAuth(), listTutorsController);

/**
 * Every demo request emails the tutor, and a student can cancel and ask again,
 * so this budget is what bounds a tutor's inbox. Per account, since the route
 * is signed-in only and a school network puts many families behind one IP.
 */
const bookingRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId ?? ipKeyGenerator(req.ip ?? ""),
  message: {
    success: false,
    data: null,
    error: {
      code: "RATE_LIMITED",
      message: "Too many demo requests in the last hour. Please try again later, or message the team.",
    },
    requestId: "",
  },
});

export const bookingsRoutes = Router();
bookingsRoutes.get("/", requireAuth(), myBookingsController);
bookingsRoutes.post("/", requireAuth(), bookingRateLimit, createBookingController);
// Before "/:id" so "requests" is not read as a booking id.
bookingsRoutes.get("/requests", requireAuth(), myDemoRequestsController);
bookingsRoutes.get("/:id", requireAuth(), getBookingController);
bookingsRoutes.patch("/:id", requireAuth(), updateBookingController);
