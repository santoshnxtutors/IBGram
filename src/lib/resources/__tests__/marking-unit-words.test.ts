import { describe, expect, it } from "vitest";

import { markNum } from "../marking";
import type { Part } from "../types";

/** Units as students type them in words, found reviewing the MYP gap batches (24 Dec 2026). */

const num = (answer: number[], unit?: string) =>
  ({ label: "a", text: "", marks: 2, kind: "num", answer, unit, solution: "", scheme: [] }) as Part;
const right = (part: Part, given: string) => markNum(part, given).correct;

describe("unit words", () => {
  it("reads each word of a compound unit", () => {
    for (const given of ["5.04 L/min", "5.04 litres per minute", "5.04 litres/min", "5.04 L per min"]) expect(right(num([5.04], "L/min"), given), given).toBe(true);
    for (const given of ["12 m/s", "12 metres per second", "12 m s^-1", "12 ms^-1"]) expect(right(num([12], "m/s"), given), given).toBe(true);
    for (const given of ["67.3 g/L", "67.3 g per litre"]) expect(right(num([67.3], "g/L"), given), given).toBe(true);
    for (const given of ["30 kg/ha", "30 kg per hectare"]) expect(right(num([30], "kg/ha"), given), given).toBe(true);
    for (const given of ["2.5 %/min", "2.5 % per minute"]) expect(right(num([2.5], "%/min"), given), given).toBe(true);
    for (const given of ["96 km/h", "96 kph", "96 km per hour"]) expect(right(num([96], "km/h"), given), given).toBe(true);
  });

  it("knows the named units", () => {
    expect(right(num([4], "Ω"), "4 ohms")).toBe(true);
    expect(right(num([50], "Hz"), "50 hertz")).toBe(true);
    expect(right(num([12], "N"), "12 newtons")).toBe(true);
    expect(right(num([3.2], "MW"), "3.2 megawatts")).toBe(true);
    expect(right(num([100], "t"), "100 tonnes")).toBe(true);
    expect(right(num([14.1], "m²"), "14.1 square metres")).toBe(true);
    expect(right(num([76], "%"), "76 percent")).toBe(true);
    expect(right(num([76], "%"), "76 per cent")).toBe(true);
    expect(right(num([14142], "€"), "14142 euros")).toBe(true);
    expect(right(num([1750], "bp"), "1750 base pairs")).toBe(true);
  });

  it("treats the same quantity under another name as the same unit", () => {
    expect(right(num([870], "cm³"), "870 mL")).toBe(true);
    expect(right(num([870], "mL"), "870 cm3")).toBe(true);
    expect(right(num([21.6], "J/s"), "21.6 W")).toBe(true);
    expect(right(num([1.1], "°C"), "1.1 degrees")).toBe(true);
    expect(right(num([1.1], "°C"), "1.1 degrees C")).toBe(true);
  });

  it("still rejects a different unit", () => {
    expect(right(num([5], "m/s"), "5 km/h")).toBe(false);
    expect(right(num([12], "breaths per minute"), "12 litres per minute")).toBe(false);
    expect(right(num([12], "breaths per minute"), "12 per minute")).toBe(true);
    expect(right(num([4], "Ω"), "4 V")).toBe(false);
    expect(right(num([870], "cm³"), "870 L")).toBe(false);
  });

  it("reads a number after a time word", () => {
    expect(right(num([21], "day"), "day 21")).toBe(true);
    expect(right(num([21]), "Day 21")).toBe(true);
    expect(right(num([21]), "day 22")).toBe(false);
  });

  it("reads C and F as degrees only where a temperature is asked for", () => {
    expect(right(num([37.5], "°C"), "37.5 C")).toBe(true);
    expect(right(num([37.5], "°C"), "37.5 celsius")).toBe(true);
    expect(right(num([100.94], "°F"), "100.94 F")).toBe(true);
    expect(right(num([100.94], "°F"), "100.94 fahrenheit")).toBe(true);
    expect(right(num([37.5], "°C"), "37.5 F")).toBe(false);
    // C asked for is coulombs: a temperature unit is not it.
    expect(right(num([7.5], "C"), "7.5 °C")).toBe(false);
    expect(right(num([7.5], "C"), "7.5 coulombs")).toBe(true);
  });

  it("reads pounds as lb for a mass and as £ for money", () => {
    expect(right(num([6.6], "lb"), "6.6 pounds")).toBe(true);
    expect(right(num([6.6], "lb"), "6.6 lbs")).toBe(true);
    expect(right(num([12], "pounds"), "£12")).toBe(true);
    expect(right(num([12], "pounds"), "12 lb")).toBe(false);
  });
});
