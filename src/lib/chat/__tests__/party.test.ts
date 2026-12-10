import { describe, expect, it } from "vitest";
import { partyFor } from "@/lib/chat/shape";

const named = { firstName: "Asha", lastName: "Rao", email: "asha@example.com" };
const nameless = { firstName: null, lastName: null, email: "kid@example.com" };

describe("partyFor", () => {
  it("never gives a tutor the student's email, not even as the name", () => {
    expect(partyFor("tutor", named)).toEqual({ name: "Asha Rao", email: "" });
    expect(partyFor("tutor", nameless)).toEqual({ name: "Student", email: "" });
  });

  it("gives a student the tutor's name and email as before", () => {
    expect(partyFor("student", named)).toEqual({ name: "Asha Rao", email: "asha@example.com" });
    expect(partyFor("student", nameless)).toEqual({ name: "kid@example.com", email: "kid@example.com" });
  });
});
