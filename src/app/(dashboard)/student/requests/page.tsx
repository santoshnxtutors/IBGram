import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  EmptyInvite,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  StatusDot,
  formatRelative,
  studentButton,
  type DotTone,
  type SpineState,
} from "@/components/student";
import { MODES, URGENCIES } from "@/app/(dashboard)/tutor/_lib/t2-data";
import { getServerUser } from "@/lib/auth/server";
import { requestStateFromStatus, type RequestState } from "@/lib/student/proposals";

import { CloseRequest } from "./_components/close-request";
import { RequestForm, type Choice } from "./_components/request-form";
import { BUDGET_BANDS, loadRequestDesk, type MyRequest } from "./request-desk";

export const metadata: Metadata = { title: "Ask for a tutor" };
export const dynamic = "force-dynamic";

const CURRICULUM_LABEL: Record<string, string> = { IB: "IB", IGCSE: "IGCSE", BOTH: "IB and IGCSE" };

const MODE_LABEL: Record<string, string> = {
  online: "Online",
  home: "At home",
  hybrid: "Online or at home",
};

const URGENCY_LABEL: Record<string, string> = {
  immediate: "As soon as possible",
  "this-week": "This week",
  flexible: "Flexible",
};

/**
 * The family's words for a request's state. `requestStateFromStatus` decides
 * the state, so an unknown status reads as closed here exactly as it does on
 * the proposals in the Tutors page.
 */
const STATE: Record<RequestState, { label: string; tone: DotTone; spine: SpineState }> = {
  open: { label: "Open", tone: "info", spine: "active" },
  matched: { label: "Booked", tone: "ok", spine: "done" },
  closed: { label: "Closed", tone: "idle", spine: "idle" },
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function RequestRow({ request, now }: { request: MyRequest; now: Date }) {
  const state = requestStateFromStatus(request.status);
  const look = STATE[state];
  const place = request.mode === "online" ? null : [request.areaName, request.cityName].filter(Boolean).join(", ");

  return (
    <Spine state={look.spine} className="py-3.5 pr-1">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
          {request.subjectName}
          <span className="font-normal" style={{ color: "var(--ac-ink-3)" }}>
            {" "}
            · {CURRICULUM_LABEL[request.curriculum] ?? request.curriculum} · {request.grade}
          </span>
        </p>
        <span className="shrink-0">
          <StatusDot
            tone={look.tone}
            label={state === "closed" && request.closeReason === "found-elsewhere" ? "Closed — found elsewhere" : look.label}
          />
        </span>
      </div>

      <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        <span>{MODE_LABEL[request.mode] ?? request.mode}</span>
        {place && <span>· {place}</span>}
        <span>· {URGENCY_LABEL[request.urgency] ?? request.urgency}</span>
        {request.budgetBand && <span>· {request.budgetBand}</span>}
        <span>· posted {formatRelative(request.createdAt, now)}</span>
      </p>

      <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        {request.proposals > 0 ? (
          <>
            {plural(request.proposals, "proposal", "proposals")} so far.{" "}
            <Link
              href="/student/tutors"
              className="font-semibold underline underline-offset-2"
              style={{ color: "var(--ac-navy-500)" }}
            >
              {state === "open" ? "Read and answer them" : "See them"}
            </Link>
          </>
        ) : state === "open" ? (
          "No proposals yet. Matching tutors can see it now."
        ) : (
          "No tutor proposed for this one."
        )}
      </p>

      <CloseRequest requestId={request.id} open={state === "open"} />
    </Spine>
  );
}

/**
 * Ask for a tutor (studentplan.md §S3) — the one place a `StudentRequest` is
 * written.
 *
 * The family says what they need once; every verified tutor whose subjects,
 * curriculum, city and mode fit sees it, masked, in their own feed and can
 * pitch for it. Those pitches land on the Tutors page, which is where they are
 * answered — this page only posts and lists.
 */
export default async function StudentRequestsPage() {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const desk = await loadRequestDesk(user.id);
  const now = new Date(desk.now);

  const title = (
    <PageTitle
      title="Ask for a tutor"
      lede="Tell us what you need once. Verified tutors who teach it send you a proposal — a short pitch, their rate and two or three times they are free. Your name and number stay hidden until you book one."
      actions={
        <Link href="/student/tutors" {...studentButton("ghost")}>
          Browse tutors
        </Link>
      }
    />
  );

  // No form when the table is missing: a form whose every post fails is a
  // worse page than a sentence saying the section is not on yet.
  if (desk.state === "not-migrated") {
    return (
      <div className="flex flex-col gap-7">
        {title}
        <NotMigrated what="Requests" />
      </div>
    );
  }

  const curricula: Choice[] = [...new Set(desk.subjects.map((subject) => subject.curriculum))].map((value) => ({
    value,
    label: CURRICULUM_LABEL[value] ?? value,
  }));

  const cities: Choice[] = desk.cities.map((city) => ({
    value: city.slug,
    label: `${city.name} · ${plural(city.tutors, "tutor", "tutors")}`,
  }));

  // In person needs a city a tutor travels to. With none, offering it would
  // be a form that refuses every in-person request after the tap.
  const modes: Choice[] = [...MODES]
    .filter((mode) => mode === "online" || cities.length > 0)
    .map((value) => ({ value, label: MODE_LABEL[value] ?? value }));

  const profile = desk.profile;
  const firstMode = profile?.learningModes.find((mode) => modes.some((choice) => choice.value === mode));
  const defaults = {
    curriculum: curricula.find((choice) => choice.value === profile?.curriculum)?.value ?? curricula[0]?.value ?? "",
    grade: profile?.grade ?? "",
    mode: firstMode ?? "online",
    citySlug:
      desk.cities.find((city) => city.name.toLowerCase() === profile?.city.trim().toLowerCase())?.slug ?? "",
  };

  return (
    <div className="flex flex-col gap-7">
      {title}

      <Section label="New request">
        {desk.subjects.length === 0 ? (
          <EmptyInvite
            title="No verified tutor is taking requests yet"
            action={
              <Link href="/student/messages" {...studentButton("primary")}>
                Message the team
              </Link>
            }
          >
            A request only reaches verified tutors who are taking new students, and none is right now. Tell the team
            what you need and they will find somebody by hand.
          </EmptyInvite>
        ) : (
          <Panel className="p-4">
            <RequestForm
              curricula={curricula}
              subjects={desk.subjects.map((subject) => ({
                curriculum: subject.curriculum,
                value: subject.slug,
                label: `${subject.name} · ${plural(subject.tutors, "tutor", "tutors")}`,
              }))}
              modes={modes}
              cities={cities}
              urgencies={[...URGENCIES].map((value) => ({ value, label: URGENCY_LABEL[value] ?? value }))}
              bands={BUDGET_BANDS}
              defaults={defaults}
            />
          </Panel>
        )}
      </Section>

      <Section label="Your requests">
        {desk.requests.length === 0 ? (
          <EmptyInvite title="Nothing asked yet">
            Post a request above and it appears here, with how many tutors have proposed and a way to close it
            once you have found someone.
          </EmptyInvite>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {desk.requests.map((request) => (
                <li key={request.id}>
                  <RequestRow request={request} now={now} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </div>
  );
}
