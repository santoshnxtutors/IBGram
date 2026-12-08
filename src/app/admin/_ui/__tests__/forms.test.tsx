import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { AuditTrail } from "../AuditTrail";
import {
  Combobox,
  ConfirmPhrase,
  DateRange,
  Field,
  FieldGroup,
  FileDrop,
  Toggle,
  dateRangeError,
  fileProblem,
  filterOptions,
} from "../forms";

/** The §4.8 form and feedback components (gap 21): labelled, keyboard-complete, honest about errors. */

const CITIES = [
  { value: "gurgaon", label: "Gurgaon" },
  { value: "mumbai", label: "Mumbai" },
  { value: "abu-dhabi", label: "Abu Dhabi" },
];

function ControlledCombobox({ initial = null as string | null }) {
  const [value, setValue] = useState<string | null>(initial);
  return <Combobox label="City" options={CITIES} value={value} onChange={setValue} name="city" />;
}

function ControlledToggle() {
  const [on, setOn] = useState(false);
  return <Toggle label="Pause my queue" description="New work stops." checked={on} onChange={setOn} />;
}

function ControlledRange({ from = "", to = "" }) {
  const [range, setRange] = useState({ from, to });
  return <DateRange legend="Classes between" from={range.from} to={range.to} onChange={setRange} />;
}

describe("Field and FieldGroup", () => {
  it("ties the label, hint and error to the control", () => {
    render(
      <Field label="Display name" hint="As on the profile." error="Use at least three letters.">
        {(control) => <input {...control} />}
      </Field>,
    );
    const input = screen.getByLabelText("Display name");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("As on the profile. Use at least three letters.");
    expect(screen.getByRole("alert")).toHaveTextContent("Use at least three letters.");
  });

  it("names a group by its legend", () => {
    render(
      <FieldGroup legend="Queue">
        <span>inside</span>
      </FieldGroup>,
    );
    expect(screen.getByRole("group", { name: "Queue" })).toHaveTextContent("inside");
  });
});

describe("Toggle", () => {
  it("is a named switch that says which way it is set", () => {
    render(<ControlledToggle />);
    const toggle = screen.getByRole("switch", { name: "Pause my queue" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveTextContent("Off");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toHaveTextContent("On");
    expect(toggle).toHaveAccessibleDescription("New work stops.");
  });
});

describe("Combobox", () => {
  it("filters as you type and picks with the keyboard", () => {
    render(<ControlledCombobox />);
    const box = screen.getByRole("combobox", { name: "City" });
    fireEvent.change(box, { target: { value: "ab" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Abu Dhabi"]);
    fireEvent.change(box, { target: { value: "u" } });
    expect(screen.getAllByRole("option")).toHaveLength(3);

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box).toHaveAttribute("aria-activedescendant", screen.getByText("Mumbai").id);
    fireEvent.keyDown(box, { key: "Enter" });

    expect(box).toHaveValue("Mumbai");
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector('input[type="hidden"][name="city"]')).toHaveValue("mumbai");
  });

  it("puts the chosen label back on Escape, and picks with the mouse", () => {
    render(<ControlledCombobox initial="gurgaon" />);
    const box = screen.getByRole("combobox", { name: "City" });
    fireEvent.change(box, { target: { value: "zz" } });
    expect(screen.getByRole("option")).toHaveTextContent("Nothing matches “zz”");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveValue("Gurgaon");

    fireEvent.focus(box);
    fireEvent.mouseDown(screen.getByRole("option", { name: "Mumbai" }));
    expect(box).toHaveValue("Mumbai");
  });

  it("matches case-insensitively and lists everything for an empty query", () => {
    expect(filterOptions(CITIES, "  GUR ").map((option) => option.value)).toEqual(["gurgaon"]);
    expect(filterOptions(CITIES, "")).toHaveLength(3);
  });
});

describe("DateRange", () => {
  it("labels both ends and refuses a backwards range", () => {
    render(<ControlledRange from="2026-12-10" />);
    expect(screen.getByRole("group", { name: "Classes between" })).toBeInTheDocument();
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    expect(to).toHaveAttribute("min", "2026-12-10");

    fireEvent.change(to, { target: { value: "2026-12-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("The start date is after the end date.");
    expect(from).toHaveAttribute("max", "2026-12-01");
  });

  it("compares the ISO strings, with either end optional", () => {
    expect(dateRangeError("2026-12-01", "2026-12-31")).toBeNull();
    expect(dateRangeError("2026-12-31", "")).toBeNull();
    expect(dateRangeError("2026-12-31", "2026-12-01")).not.toBeNull();
  });
});

describe("FileDrop", () => {
  const pdf = (bytes: number, name = "report.pdf", type = "application/pdf") =>
    new File([new Uint8Array(bytes)], name, { type });

  it("refuses a file over the limit or of the wrong kind, in words", () => {
    expect(fileProblem({ name: "big.pdf", size: 6 * 1024 * 1024, type: "application/pdf" }, { maxBytes: 5 * 1024 * 1024 })).toBe(
      "big.pdf is 6.0 MB; the limit is 5.0 MB.",
    );
    expect(fileProblem({ name: "notes.exe", size: 10, type: "application/x-msdownload" }, { accept: [".pdf", "image/*"] })).toMatch(
      /not one of/,
    );
    expect(fileProblem({ name: "scan.PNG", size: 10, type: "image/png" }, { accept: [".pdf", "image/*"] })).toBeNull();
  });

  it("hands over good files and announces a refusal", () => {
    const onFiles = vi.fn();
    render(<FileDrop label="Attach a document" accept={[".pdf"]} maxBytes={1024} onFiles={onFiles} />);
    const input = screen.getByLabelText("Attach a document");

    fireEvent.change(input, { target: { files: [pdf(2048)] } });
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("report.pdf is 2 KB; the limit is 1 KB.");

    fireEvent.drop(input.parentElement!, { dataTransfer: { files: [pdf(100)] } });
    expect(onFiles).toHaveBeenCalledWith([expect.objectContaining({ name: "report.pdf" })]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("ConfirmPhrase", () => {
  it("is labelled by the phrase and invalid until it matches exactly", () => {
    const { rerender } = render(<ConfirmPhrase phrase="ERASE" value="erase" onChange={() => {}} />);
    const input = screen.getByLabelText("Type ERASE to confirm");
    expect(input).toHaveAttribute("aria-invalid", "true");
    rerender(<ConfirmPhrase phrase="ERASE" value="ERASE" onChange={() => {}} />);
    expect(input).toHaveAttribute("aria-invalid", "false");
  });
});

describe("AuditTrail", () => {
  const entry = {
    id: "a-1",
    action: "tutor.status",
    actor: "priya.ops",
    at: "2026-11-07T10:00:00.000Z",
    atLabel: "7 Nov 2026, 3:30 pm IST",
    reason: "Documents verified",
    diff: [{ field: "status", before: "review", after: "published" }],
  };

  it("lists who changed what, when and why", () => {
    render(<AuditTrail entries={[entry]} truncated />);
    expect(screen.getByText("tutor.status")).toBeInTheDocument();
    expect(screen.getByText("by priya.ops")).toBeInTheDocument();
    expect(screen.getByText("Documents verified")).toBeInTheDocument();
    expect(screen.getByText("7 Nov 2026, 3:30 pm IST")).toHaveAttribute("datetime", entry.at);
    expect(screen.getByText("Showing the 1 most recent changes.")).toBeInTheDocument();
  });

  it("says why it is empty", () => {
    const { rerender } = render(<AuditTrail entries={[]} />);
    expect(screen.getByText("No recorded changes yet.")).toBeInTheDocument();
    rerender(<AuditTrail entries={[]} restricted />);
    expect(screen.getByText("Change history needs the audit log capability.")).toBeInTheDocument();
  });
});

describe("ReasonDialog's typed phrase", () => {
  it("stays locked until the reason is long enough and the phrase matches", async () => {
    const { ReasonDialog } = await import("../ReasonDialog");
    const onConfirm = vi.fn();
    render(
      <ReasonDialog open title="Erase Priya's account" confirmLabel="Erase" requireTyped="ERASE" onCancel={() => {}} onConfirm={onConfirm} />,
    );
    const confirm = screen.getByRole("button", { name: "Erase" });
    fireEvent.change(screen.getByLabelText(/Why are you doing this/), { target: { value: "Asked in writing on Monday" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type ERASE to confirm"), { target: { value: "ERASE" } });
    expect(confirm).toBeEnabled();
  });
});
