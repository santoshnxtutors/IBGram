import { Router } from "express";
import { healthRoutes } from "./health.routes";
import { versionController } from "../modules/health/health.controller";
import { authRoutes } from "../modules/auth/auth.routes";
import { bookingsRoutes, tutorsRoutes } from "../modules/bookings/bookings.routes";
import { tutorProfileRoutes } from "../modules/tutor-profile/tutor-profile.routes";
import { studentProfileRoutes } from "../modules/student-profile/student-profile.routes";

export const apiRoutes = Router();

// The users, roles, audit-log and dashboard APIs are deliberately not mounted. Nothing calls
// them (the admin console reads Prisma directly), and every public signup used to get the
// "viewer" role their read checks accept, so mounted they hand any account the user list.
apiRoutes.use("/auth", authRoutes);
apiRoutes.use("/health", healthRoutes);
apiRoutes.get("/version", versionController);
apiRoutes.use("/tutors", tutorsRoutes);
apiRoutes.use("/bookings", bookingsRoutes);
apiRoutes.use("/tutor-profile", tutorProfileRoutes);
apiRoutes.use("/student-profile", studentProfileRoutes);
