import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { type Room, RoomEvent } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClassTimer } from "../ClassTimer";

import { Wire, advance, person } from "./fake-class";

/**
 * The class timer, on each person's own screen.
 *
 * The tutor sets it and the class counts it down, each screen from the moment
 * its own frame arrived. What is pinned here is what a screenshot cannot show:
 * that a student's screen keeps time with the tutor's, that only the tutor
 * can set it, and that somebody who arrives late or whose tutor's line dropped
 * is told where it has got to.
 */

let wire: Wire;

async function seat(role: string, identity = `${role}-1`) {
  const room = wire.join(person(role, identity));
  const view = render(<ClassTimer room={room as unknown as Room} leads={role === "tutor"} />);
  await advance(0);
  return { room, unmount: view.unmount, ...within(view.container) };
}

type Seat = Awaited<ReturnType<typeof seat>>;

const press = async (on: Seat, name: string) => {
  fireEvent.click(on.getByRole("button", { name }));
  await advance(0);
};

async function start(tutor: Seat, minutes: number) {
  await press(tutor, "Timer");
  await press(tutor, `${minutes} min`);
}

beforeEach(() => {
  vi.useFakeTimers();
  wire = new Wire();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the class timer", () => {
  it("counts down on every screen, amber for the last ten seconds, then says time's up and goes", async () => {
    const tutor = await seat("tutor");
    const student = await seat("student");
    expect(student.queryByRole("timer")).toBeNull();

    await start(tutor, 1);
    expect(student.getByRole("timer")).toHaveTextContent("1:00");
    await advance(1_000);
    expect(student.getByRole("timer")).toHaveTextContent("0:59");
    expect(tutor.getByRole("timer")).toHaveTextContent("0:59");
    expect(student.getByRole("timer").getAttribute("style")).not.toContain("--ac-warn");

    await advance(49_000);
    expect(student.getByRole("timer")).toHaveTextContent("0:10");
    expect(student.getByRole("timer").getAttribute("style")).toContain("--ac-warn");

    await advance(10_000);
    expect(student.getByRole("timer")).toHaveTextContent("Time's up");
    await advance(5_000);
    expect(student.queryByRole("timer")).toBeNull();
    expect(tutor.queryByRole("timer")).toBeNull();
    expect(tutor.getByRole("button", { name: "Timer" })).toBeInTheDocument();
  });

  it("pauses, resumes, takes an extra minute and stops, for everybody", async () => {
    const tutor = await seat("tutor");
    const student = await seat("student");
    await start(tutor, 3);
    await advance(10_000);

    await press(tutor, "Pause");
    await advance(30_000);
    expect(student.getByRole("timer")).toHaveTextContent("2:50");
    expect(student.getByRole("timer")).toHaveTextContent("paused");

    await press(tutor, "Resume");
    await advance(1_000);
    expect(student.getByRole("timer")).toHaveTextContent("2:49");

    await press(tutor, "+1 min");
    expect(student.getByRole("timer")).toHaveTextContent("3:49");

    await press(tutor, "Stop");
    expect(student.queryByRole("timer")).toBeNull();
  });

  it("travels as the time left and whether it runs, never as the moment it ends", async () => {
    const tutor = await seat("tutor");
    await seat("student");
    await start(tutor, 5);

    const [frame] = wire.from("tutor-1", "timer");
    expect(frame!.body).toEqual({ left: 300_000, running: true });
    expect(frame!.reliable).toBe(true);
  });

  it("is set by the tutor only: a student's frame is ignored", async () => {
    await seat("tutor");
    const student = await seat("student");
    wire.join(person("student", "student-2"));
    wire.join(person("parent"));

    await wire.deliver("student-1", "timer", { left: 60_000, running: true }, "student-2");
    await wire.deliver("student-1", "timer", { left: 60_000, running: true }, "parent-1");
    expect(student.queryByRole("timer")).toBeNull();

    await wire.deliver("student-1", "timer", { left: 60_000, running: true }, "tutor-1");
    expect(student.getByRole("timer")).toHaveTextContent("1:00");
  });

  it("gives a student nothing to set it with", async () => {
    const student = await seat("student");
    expect(student.queryByRole("button")).toBeNull();
  });
});

describe("the class timer for somebody who was not there to be told", () => {
  it("is told to a student who arrives late, at the time left then", async () => {
    const tutor = await seat("tutor");
    await start(tutor, 5);
    await advance(20_000);

    const late = await seat("student");
    expect(late.getByRole("timer")).toHaveTextContent("4:40");
    expect(wire.from("tutor-1", "timer").at(-1)!.to).toEqual(["student-1"]);
  });

  it("says nothing to a newcomer while no timer is set", async () => {
    await seat("tutor");
    await seat("student");
    expect(wire.from("tutor-1", "timer")).toEqual([]);
  });

  it("is told again when the tutor's line comes back, a pause made while it was down included", async () => {
    const tutor = await seat("tutor");
    const student = await seat("student");
    await start(tutor, 3);

    wire.drop("tutor-1");
    await press(tutor, "Pause");
    await advance(5_000);
    expect(student.getByRole("timer")).toHaveTextContent("2:55");
    expect(wire.refused).toBe(0);

    await wire.back("tutor-1", RoomEvent.Reconnected);
    await advance(5_000);
    expect(student.getByRole("timer")).toHaveTextContent("3:00");
    expect(student.getByRole("timer")).toHaveTextContent("paused");
  });

  it("is taken off everybody when it was stopped with the line down", async () => {
    const tutor = await seat("tutor");
    const student = await seat("student");
    await start(tutor, 3);

    wire.drop("tutor-1");
    await press(tutor, "Stop");
    expect(student.getByRole("timer")).toBeInTheDocument();

    await wire.back("tutor-1", RoomEvent.Reconnected);
    expect(student.queryByRole("timer")).toBeNull();
  });
});
