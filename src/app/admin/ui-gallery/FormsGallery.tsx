"use client";

import { useState } from "react";

import {
  Combobox,
  ConfirmPhrase,
  DateRange,
  Field,
  FieldGroup,
  FileDrop,
  INPUT_CLASS,
  INPUT_STYLE,
  InlineError,
  Toggle,
} from "../_ui/forms";
import { Panel } from "../_ui/page-shell";

const CITIES = ["Gurgaon", "Delhi", "Noida", "Mumbai", "Pune", "Bengaluru", "Hyderabad", "Dubai", "Abu Dhabi", "Riyadh"].map(
  (city) => ({ value: city.toLowerCase().replace(/\s+/g, "-"), label: city }),
);

/** The form controls, live, so keyboard and error states can be tried rather than imagined. */
export function FormsGallery() {
  const [name, setName] = useState("");
  const [city, setCity] = useState<string | null>(null);
  const [range, setRange] = useState({ from: "", to: "" });
  const [paused, setPaused] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [phrase, setPhrase] = useState("");

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel>
        <div className="space-y-3">
          <Field
            label="Display name"
            hint="As it appears on the public profile."
            error={name.length > 0 && name.trim().length < 3 ? "Use at least three letters." : null}
          >
            {(control) => (
              <input
                {...control}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className={INPUT_CLASS}
                style={INPUT_STYLE}
              />
            )}
          </Field>
          <Field label="Curriculum">
            {(control) => (
              <select {...control} defaultValue="IB" className={INPUT_CLASS} style={INPUT_STYLE}>
                <option>IB</option>
                <option>IGCSE</option>
                <option>A Level</option>
              </select>
            )}
          </Field>
          <Combobox label="City" options={CITIES} value={city} onChange={setCity} placeholder="Start typing a city" />
        </div>
      </Panel>

      <Panel>
        <div className="space-y-3">
          <DateRange legend="Classes between" from={range.from} to={range.to} onChange={setRange} />
          <FieldGroup legend="Queue">
            <Toggle
              label="Pause my queue"
              description="New work stops being routed to you."
              checked={paused}
              onChange={setPaused}
            />
          </FieldGroup>
        </div>
      </Panel>

      <Panel>
        <FileDrop
          label="Attach a document"
          hint="PDF or an image, up to 5 MB."
          accept={[".pdf", "image/*"]}
          maxBytes={5 * 1024 * 1024}
          multiple
          onFiles={(chosen) => setFiles(chosen.map((file) => file.name))}
        />
        {files.length > 0 && (
          <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            Chosen: {files.join(", ")}. The gallery uploads nothing.
          </p>
        )}
      </Panel>

      <Panel>
        <div className="space-y-3">
          <ConfirmPhrase phrase="ERASE" value={phrase} onChange={setPhrase} accent="var(--ac-danger)" />
          <InlineError>An error under a control reads like this.</InlineError>
        </div>
      </Panel>
    </div>
  );
}
