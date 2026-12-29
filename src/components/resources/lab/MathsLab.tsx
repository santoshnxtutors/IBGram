"use client";

import { useState } from "react";

import type { Lab } from "@/lib/resources/lab";

import { FloatingWindow } from "../FloatingWindow";
import { Argand } from "./Argand";
import { BESIDE, chip, useWidth } from "./bits";
import { Space } from "./Space";
import { UnitCircle } from "./UnitCircle";

const TABS: [Lab["tool"], string][] = [["space", "3D space"], ["circle", "Unit circle"], ["complex", "Complex numbers"]];

/** The maths lab: space to turn, a circle to walk round, numbers to drag. */
export function MathsLab({ open, onClose, onToggle }: { open: boolean; onClose: () => void; onToggle?: () => void }) {
  const [tool, setTool] = useState<Lab["tool"]>("space");
  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_lab_v1"
      title="Maths lab"
      shortcut="l"
      tint={false}
      tips="3D space: type a point, vector, line, plane or surface, then drag to turn it. Any other letter gets a slider. Unit circle: drag the point. Complex numbers: drag z and w. Alt+L opens or closes the lab."
      defaultW={560}
      minW={300}
      maxW={1000}
      defaultRight={120}
    >
      {(w) => (
        <div className="max-h-[78vh] overflow-y-auto">
          <div className="flex flex-wrap gap-1.5 border-b border-[#e3eaf3] p-2.5" role="tablist" aria-label="Maths lab tools">
            {TABS.map(([id, name]) => (
              <button key={id} type="button" role="tab" aria-selected={tool === id} className={chip(tool === id)} onClick={() => setTool(id)}>{name}</button>
            ))}
          </div>
          {tool === "space" ? <Space width={w - 22} /> : tool === "circle" ? <UnitCircle width={w - 22} /> : <Argand width={w - 22} />}
        </div>
      )}
    </FloatingWindow>
  );
}

/** The same tools inside a note, starting from the picture the note is about. */
export function LabInNote({ lab }: { lab: Lab }) {
  const [ref, full] = useWidth(780);
  const beside = full >= 940;
  const w = beside ? full - BESIDE : full - 20;
  return (
    <div ref={ref} className="mt-5 overflow-hidden rounded-2xl border border-[#2f7bff]/20 bg-white">
      <p className="border-b border-[#2f7bff]/12 bg-[#2f7bff]/[.06] px-4 py-3 font-semibold text-[#14397f]">{`Try it: ${lab.task}`}</p>
      {lab.tool === "space" ? <Space width={w} rows={lab.rows} view={lab.view} values={lab.values} bare beside={beside} /> : lab.tool === "circle" ? <UnitCircle width={w} start={lab.angle} beside={beside} /> : <Argand width={w} op={lab.op} beside={beside} />}
    </div>
  );
}
