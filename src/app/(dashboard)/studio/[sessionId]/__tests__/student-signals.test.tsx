import { type ComponentProps } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { Room } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Controls } from "../Controls";

import { type Person, Wire, advance, person } from "./fake-class";

/**
 * "Got it" and "I'm lost", the student's two buttons in the bar.
 *
 * "Got it" floats on the tutor's screen for a few seconds and is kept nowhere;
 * "I'm lost" is handed to the doubt path (its own tests are in
 * side-panel-thread). These pin who may send them, who sees them, and that a
 * drummed button or a scripted browser cannot fill the tutor's screen.
 */

let wire: Wire;

const named = (role: string, identity: string, name: string): Person => ({ identity, name, attributes: { role } });

async function seat(who: Person, extra: Partial<ComponentProps<typeof Controls>> = {}) {
  const role = who.attributes.role!;
  const room = wire.join(who);
  const view = render(
    <Controls
      canPublish
      canModerate={role === "tutor"}
      micOn={false}
      camOn={false}
      sharing={false}
      connected
      onToggleMic={() => {}}
      onToggleCam={() => {}}
      onToggleShare={() => {}}
      onToggleHand={role === "tutor" ? undefined : () => {}}
      lowBandwidth={false}
      onToggleLowBandwidth={() => {}}
      onLeave={() => {}}
      onEndForAll={async () => {}}
      room={room as unknown as Room}
      role={role}
      {...extra}
    />,
  );
  await advance(0);
  return { room, ...within(view.container) };
}

type Seat = Awaited<ReturnType<typeof seat>>;

const gotIt = async (on: Seat) => {
  fireEvent.click(on.getByRole("button", { name: "Got it" }));
  await advance(0);
};
const floating = (on: Seat) => on.queryByRole("status")?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Got it", () => {
  it("floats the student's first name on the tutor's screen for about three and a half seconds", async () => {
    const tutor = await seat(person("tutor"));
    const student = await seat(named("student", "student-1", "Asha Rao"));

    await gotIt(student);
    expect(floating(tutor)).toBe("Asha got it");
    // A frame of its own, on its own topic, and nothing kept.
    expect(wire.from("student-1", "signal").map((frame) => [frame.body, frame.reliable])).toEqual([[{ kind: "got-it" }, true]]);

    await advance(3_400);
    expect(floating(tutor)).toBe("Asha got it");
    await advance(200);
    expect(floating(tutor)).toBeNull();
  });

  it("says it once however many say it at once", async () => {
    const tutor = await seat(person("tutor"));
    const asha = await seat(named("student", "student-1", "Asha Rao"));
    const ben = await seat(named("student", "student-2", "Ben"));
    await gotIt(asha);
    await gotIt(ben);
    expect(floating(tutor)).toBe("Asha and Ben got it");
  });

  it("goes once in three seconds from each student, from the button and from a scripted browser alike", async () => {
    const tutor = await seat(person("tutor"));
    const student = await seat(named("student", "student-1", "Asha Rao"));

    await gotIt(student);
    expect(student.getByRole("button", { name: "Sent" })).toBeDisabled();
    fireEvent.click(student.getByRole("button", { name: "Sent" }));
    await advance(2_900);
    expect(wire.from("student-1", "signal")).toHaveLength(1);

    // Straight onto the wire, past the button: not taken, so it does not keep the name up longer.
    await wire.deliver("tutor-1", "signal", { kind: "got-it" }, "student-1");
    await advance(700);
    expect(floating(tutor)).toBeNull();

    expect(student.getByRole("button", { name: "Got it" })).toBeEnabled();
    await gotIt(student);
    expect(floating(tutor)).toBe("Asha got it");
  });

  it("is taken from a student's seat only, by the role signed into the token", async () => {
    const tutor = await seat(person("tutor"));
    wire.join(named("parent", "parent-1", "Meera Rao"));
    wire.join(named("tutor", "tutor-2", "Co Tutor"));

    await wire.deliver("tutor-1", "signal", { kind: "got-it" }, "parent-1");
    await wire.deliver("tutor-1", "signal", { kind: "got-it" }, "tutor-2");
    expect(floating(tutor)).toBeNull();
  });

  it("is shown to the tutor and nobody else", async () => {
    await seat(person("tutor"));
    const other = await seat(named("student", "student-2", "Ben"));
    const student = await seat(named("student", "student-1", "Asha Rao"));
    await gotIt(student);
    expect(floating(other)).toBeNull();
  });
});

describe("the student's buttons", () => {
  it("are a student's: a parent sitting in and the tutor have neither", async () => {
    const parent = await seat(person("parent"), { onLost: () => {} });
    const tutor = await seat(person("tutor"));
    for (const bar of [parent, tutor]) {
      expect(bar.queryByRole("button", { name: "Got it" })).toBeNull();
      expect(bar.queryByRole("button", { name: "I'm lost" })).toBeNull();
    }
  });

  it("say I'm lost through the doubt path, and tell the student their tutor has been told", async () => {
    const onLost = vi.fn();
    const student = await seat(person("student"), { onLost });

    fireEvent.click(student.getByRole("button", { name: "I'm lost" }));
    await advance(0);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(student.getByRole("status")).toHaveTextContent("Your tutor has been told.");
    // Once is enough: pressed again straight away it would pin the same doubt twice.
    expect(student.getByRole("button", { name: "I'm lost" })).toBeDisabled();

    await advance(5_000);
    expect(student.queryByRole("status")).toBeNull();
    expect(student.getByRole("button", { name: "I'm lost" })).toBeEnabled();
  });

  it("wait for the connection", async () => {
    const student = await seat(person("student"), { onLost: () => {}, connected: false });
    expect(student.getByRole("button", { name: "Got it" })).toBeDisabled();
    expect(student.getByRole("button", { name: "I'm lost" })).toBeDisabled();
  });
});
