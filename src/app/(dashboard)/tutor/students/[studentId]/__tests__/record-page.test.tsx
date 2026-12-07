import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { threadToOpen } from "@/components/threads/deep-link";
import type { RosterRow, StudentRecord } from "../../../_lib/t5-data";

/**
 * A student's record, RENDERED: where its Message button goes.
 *
 * It linked to the bare /tutor/messages, and a chat opened without a thread
 * named shows the newest one. A tutor on Asha's record who pressed Message
 * landed in another family's thread with the composer open, and only the name
 * in the header said so. The roster row already linked to the student's own
 * thread; this button was missed.
 *
 * The loader is mocked; what is under test is what the page does with it.
 */
const data = vi.hoisted(() => ({ loadStudent: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/tutor/students/stu-asha",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
}));

vi.mock("../../../_lib/t5-data", () => ({ loadStudent: data.loadStudent }));
vi.mock("../../../_lib/t3-data", () => ({ MIGRATION_PENDING: "migration-pending" }));
vi.mock("../../../_lib/t3-library-data", () => ({ loadStudentResources: async () => [] }));
// Both islands post server actions that reach Prisma. Neither is under test.
vi.mock("../ProgressSharing", () => ({ ProgressSharing: () => null }));
vi.mock("../../../library/AttachedResources", () => ({ AttachedResources: () => null }));

const Page = (await import("../page")).default;

function student(over: Partial<RosterRow> = {}): RosterRow {
  return {
    id: "stu-asha",
    displayName: "Asha Verma",
    subject: "Physics HL",
    status: "active",
    readOnly: false,
    lastSessionAt: null,
    nextSessionAt: null,
    sessionsRemaining: null,
    band: null,
    parentContact: null,
    parentContactWithheld: null,
    attendance: { n: 0, of: 0 },
    mark: null,
    lastMessageAt: null,
    conversationId: "conv-asha",
    subjects: ["Physics HL"],
    classesTaught: 0,
    assignedAt: null,
    pack: null,
    ...over,
  };
}

function record(entry: RosterRow): StudentRecord {
  return {
    viewer: { userId: "user-priya", tutorId: "tutor-1", slug: "priya-menon", displayName: "Priya Menon", currency: "INR" },
    entry,
    sessions: [],
    progress: [],
    reviews: [],
    payments: [],
    missing: false,
  };
}

/** Every link on the record into the tutor's inbox. */
async function inboxLinks(entry: RosterRow): Promise<string[]> {
  data.loadStudent.mockResolvedValue(record(entry));
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ studentId: entry.id }) }));
  return [...html.matchAll(/href="(\/tutor\/messages[^"]*)"/g)].map((match) => match[1]!);
}

/** The tutor's chat list as the inbox loads it, newest first: another student's thread is on top. */
const INBOX = ["conv-rohan", "conv-asha"];
const opens = (href: string) => threadToOpen(new URL(href, "https://www.ibgram.com").search, INBOX);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Message on a student's record", () => {
  it("opens the thread with this student, not whichever thread is newest", async () => {
    const links = await inboxLinks(student());

    expect(links).toHaveLength(1);
    expect(opens(links[0]!)).toBe("conv-asha");
  });

  it("is not offered while there is no thread with this student", async () => {
    // The bare inbox would open Rohan's thread under a button that says it
    // messages Asha. The roster shows no button in this case either.
    expect(await inboxLinks(student({ conversationId: null }))).toEqual([]);
  });
});
