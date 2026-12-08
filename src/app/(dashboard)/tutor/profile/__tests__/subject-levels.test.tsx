import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { assessProfile } from "@/lib/tutor/profile-completeness";

import { toSnapshot } from "../Completeness";
import { SubjectLevels } from "../SubjectLevels";

/**
 * The picker's subject names carry no level ("Physics", not "Physics HL"), and
 * the completeness track counts a subject as done only with one — so until
 * the editor had a level field, no profile built here could ever publish.
 */

const INTRO =
  "I have taught IB Physics for nine years, examine for the IB, and help students turn their past-paper mistakes into marks they keep.";

const props = {
  ibSubjects: ["Physics"],
  igcseSubjects: [],
  subjectLevels: {} as Record<string, string>,
  curricula: { ib: true, igcse: false },
  city: "Gurugram",
  areas: "",
  sectors: "",
  societies: "",
  modes: ["online"],
  languages: ["English"],
  rate: "2500",
  experience: "9",
  education: "MSc Physics",
  bio: "Physics, made clear.",
  about: INTRO,
  avatarUrl: "/api/media/tutor-photos/asha.jpg",
  slug: "asha",
  published: false,
};

describe("the editor's completeness track", () => {
  it("counts a picked subject as done once its level is typed", () => {
    expect(assessProfile(toSnapshot(props)).blocking).toContain("subjects");

    const verdict = assessProfile(toSnapshot({ ...props, subjectLevels: { "IB:Physics": "HL" } }));
    expect(verdict.blocking).not.toContain("subjects");
    expect(verdict.canPublish).toBe(true);
  });

  it("reads the longer of bio and about as the introduction, as the server does", () => {
    expect(toSnapshot(props).intro).toBe(INTRO);
  });
});

describe("SubjectLevels", () => {
  it("labels one input per subject and reports the level under its key", () => {
    const onChange = vi.fn();
    render(<SubjectLevels curriculum="IGCSE" subjects={["Biology", "Physics"]} levels={{ "IGCSE:Physics": "Core" }} onChange={onChange} />);

    expect(screen.getByLabelText("Physics")).toHaveProperty("value", "Core");
    fireEvent.change(screen.getByLabelText("Biology"), { target: { value: "Extended" } });
    expect(onChange).toHaveBeenCalledWith("IGCSE:Biology", "Extended");
  });

  it("renders nothing before a subject is picked", () => {
    const { container } = render(<SubjectLevels curriculum="IB" subjects={[]} levels={{}} onChange={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
});
