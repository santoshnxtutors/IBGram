import { describe, expect, it } from "vitest";
import { planAdminSeed } from "../seed-admin";

describe("planAdminSeed", () => {
  it("moves the existing admin to a changed ADMIN_EMAIL instead of creating a second user", () => {
    // The old upsert-by-email chose "create" here, and `username @unique`
    // failed the deploy after PM2 had already been stopped.
    expect(planAdminSeed(null, { id: "admin" })).toEqual({ action: "update", id: "admin", setEmail: true });
  });

  it("keeps the admin's email when another account already holds the new one, and never promotes that account", () => {
    expect(planAdminSeed({ id: "someone-else" }, { id: "admin" })).toEqual({
      action: "update",
      id: "admin",
      setEmail: false,
    });
  });

  it("updates the row both lookups agree on", () => {
    expect(planAdminSeed({ id: "admin" }, { id: "admin" })).toEqual({ action: "update", id: "admin", setEmail: true });
  });

  it("still finds the admin by email when only ADMIN_USERNAME changed", () => {
    expect(planAdminSeed({ id: "admin" }, null)).toEqual({ action: "update", id: "admin", setEmail: true });
  });

  it("creates only when neither the email nor the username exists", () => {
    expect(planAdminSeed(null, null)).toEqual({ action: "create" });
  });
});
