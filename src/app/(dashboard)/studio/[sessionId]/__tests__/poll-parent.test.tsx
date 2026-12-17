import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FakeRoom, type Person, Wire, person } from "./fake-class";

/**
 * A parent sitting in on a poll.
 *
 * They see the question, because the class is their child's, and they are not
 * counted: the tutor's distribution is the students' answers, by the role
 * signed into each sender's token, whatever a browser sends.
 */

const server = vi.hoisted(() => ({ vote: vi.fn(async () => {}) }));
vi.mock("../poll-actions", () => ({
  openPollAction: vi.fn(async () => {}),
  closePollAction: vi.fn(async () => {}),
  revealPollAction: vi.fn(async () => {}),
  votePollAction: server.vote,
}));

const { Polls } = await import("../Polls");

let wire: Wire;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });

async function seat(who: Person) {
  const room: FakeRoom = wire.join(who);
  const role = who.attributes.role!;
  const view = render(<Polls room={room as never} roomId="room-1" role={role} canModerate={role === "tutor"} />);
  await settle();
  return within(view.container);
}

const press = async (button: HTMLElement) => {
  fireEvent.click(button);
  await settle();
};

beforeEach(() => {
  wire = new Wire();
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("a poll with a parent sitting in", () => {
  async function asked() {
    const tutor = await seat(person("tutor"));
    await press(tutor.getByRole("button", { name: /^True \/ False/ }));
    fireEvent.change(tutor.getByLabelText("Poll question"), { target: { value: "Is it continuous?" } });
    await press(tutor.getByRole("button", { name: "Ask it" }));
    return tutor;
  }

  it("shows the parent the question, with nothing to press", async () => {
    await asked();
    const parent = await seat(person("parent"));

    expect(parent.getByText("Is it continuous?")).toBeInTheDocument();
    expect(parent.getByRole("button", { name: "True" })).toBeDisabled();
    expect(parent.getByRole("status")).toHaveTextContent("Only students answer");

    await press(parent.getByRole("button", { name: "True" }));
    expect(wire.from("parent-1", "poll")).toEqual([]);
    expect(server.vote).not.toHaveBeenCalled();
  });

  it("counts the students' answers and not a parent's, whatever the parent's browser sends", async () => {
    const tutor = await asked();
    await seat(person("parent"));
    const student = await seat(person("student"));
    const poll = wire.from("tutor-1", "poll")[0]!.body as { id: string };

    await wire.deliver("tutor-1", "poll", { kind: "poll.vote", id: poll.id, choice: 0 }, "parent-1");
    expect(tutor.getByRole("status")).toHaveTextContent("0 answers in");

    await press(student.getByRole("button", { name: "True" }));
    expect(tutor.getByRole("status")).toHaveTextContent("1 answer in");
  });
});
