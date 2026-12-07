import { describe, expect, it } from "vitest";

import { cancelledByFromAdminReason, cancelledByFromAttendance, cancelledByLabel } from "../attribution";

describe("cancellation attribution", () => {
  it("records the cause, not the operator who clicked", () => {
    expect(cancelledByFromAdminReason("tutor")).toBe("tutor");
    expect(cancelledByFromAdminReason("student")).toBe("student");
    expect(cancelledByFromAdminReason("operations")).toBe("admin");
    // Nobody joined: recorded, blamed on neither side.
    expect(cancelledByFromAdminReason("no-show")).toBe("system");
  });

  it("blames the tutor for an absent or excused tutor, whatever the student did", () => {
    expect(cancelledByFromAttendance("absent", "cancelled")).toBe("tutor");
    expect(cancelledByFromAttendance("excused", "cancelled")).toBe("tutor");
    expect(cancelledByFromAttendance("present", "cancelled")).toBe("student");
    expect(cancelledByFromAttendance("present", "no_show")).toBe("student");
  });

  it("clears attribution when a correction makes the class completed", () => {
    expect(cancelledByFromAttendance("absent", "completed")).toBeNull();
  });

  it("labels known values and nothing else", () => {
    expect(cancelledByLabel("tutor")).toBe("Cancelled by the tutor");
    expect(cancelledByLabel(null)).toBeNull();
    expect(cancelledByLabel("constructor")).toBeNull();
  });
});
