// @vitest-environment node
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

/**
 * POST /bookings emails the tutor on every call, and nothing else bounds it:
 * a student can cancel and ask again. Ten an hour per account, then 429.
 */

vi.mock("@ibgram/authentication", () => ({
  requireAuth: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.auth = { userId: String(req.header("x-user")) } as express.Request["auth"];
    next();
  },
}));
vi.mock("../bookings.controller", () => {
  const ok = (_req: express.Request, res: express.Response) => res.status(201).json({ ok: true });
  return {
    createBookingController: ok,
    getBookingController: ok,
    listTutorsController: ok,
    myBookingsController: ok,
    myDemoRequestsController: ok,
    updateBookingController: ok,
  };
});

const { bookingsRoutes } = await import("../bookings.routes");
const app = express().use(express.json()).use("/bookings", bookingsRoutes);

const book = (user: string) => request(app).post("/bookings").set("x-user", user).send({});

describe("POST /bookings rate limit", () => {
  it("refuses the 11th request from one account inside the hour, and not another account's first", async () => {
    for (let i = 0; i < 10; i++) expect((await book("spammer")).status).toBe(201);

    const eleventh = await book("spammer");
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.error.code).toBe("RATE_LIMITED");

    expect((await book("someone-else")).status).toBe(201);
  });
});
