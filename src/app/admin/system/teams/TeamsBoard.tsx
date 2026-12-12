"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import type { ActionResult } from "../../_lib/staff-actions";
import { ReasonDialog } from "../../_ui/ReasonDialog";

type Member = {
  membershipId: string;
  staffId: string;
  name: string;
  level: string;
  role: string;
  joinedAt: string;
};

export type Team = {
  teamId: string;
  name: string;
  leadId: string | null;
  leadName: string | null;
  members: Member[];
  pastMemberCount: number;
};

type Pending = {
  title: string;
  detail: string;
  confirmLabel: string;
  tone: "danger" | "normal";
  run: (reason: string) => Promise<ActionResult>;
};

/**
 * Teams, with membership as a dated assignment.
 *
 * Leaving a team ends the membership rather than deleting it, which is why
 * each team also reports how many past members it has: a team that has churned
 * through nine people is worth knowing about, and a hard delete would have
 * hidden it.
 */
export function TeamsBoard({
  teams,
  staff,
  editable,
  actions,
}: {
  teams: Team[];
  staff: Array<{ staffId: string; name: string; level: string }>;
  editable: boolean;
  actions: {
    createTeam: (form: FormData) => Promise<ActionResult>;
    addMember: (form: FormData) => Promise<ActionResult>;
    endMembership: (form: FormData) => Promise<ActionResult>;
    setLead: (form: FormData) => Promise<ActionResult>;
  };
}) {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [picks, setPicks] = useState<Record<string, string>>({});

  function form(entries: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return data;
  }

  function ask(next: Pending) {
    setNotice(null);
    setDialogError(null);
    setPending(next);
  }

  async function confirm(reason: string) {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    try {
      const result = await pending.run(reason);
      if (!result.ok) {
        setDialogError(result.error);
        return;
      }
      setPending(null);
      setNotice(result.message ?? "Saved.");
      router.refresh();
    } catch {
      setDialogError("That did not save. Try again, or check the server log.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)", fontSize: "var(--ac-text-xs)" }}
        >
          {notice}
        </p>
      )}

      {editable && (
        <section
          className="flex flex-wrap items-end gap-2 rounded-[var(--ac-radius)] border p-4"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        >
          <label className="min-w-[200px] flex-1">
            <span className={labelClass}>New team</span>
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Admissions"
              className={inputClass}
            />
          </label>
          <button
            type="button"
            disabled={newName.trim().length < 2}
            onClick={() =>
              ask({
                title: `Create the team "${newName.trim()}"`,
                detail: "Teams group people for routing and reporting. You can add members next.",
                confirmLabel: "Create team",
                tone: "normal",
                run: (reason) => actions.createTeam(form({ name: newName.trim(), reason })),
              })
            }
            className={primaryButton}
          >
            Create
          </button>
        </section>
      )}

      {teams.length === 0 ? (
        <p
          className="rounded-[var(--ac-radius)] border border-dashed p-4"
          style={{
            borderColor: "var(--ac-line-strong)",
            color: "var(--ac-ink-3)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          No teams yet. A team is a named group with a lead; scopes decide where its people may act.
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {teams.map((team) => {
            const notOnTeam = staff.filter(
              (person) => !team.members.some((member) => member.staffId === person.staffId),
            );
            return (
              <section
                key={team.teamId}
                className="rounded-[var(--ac-radius)] border p-4"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2
                    className="font-semibold"
                    style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}
                  >
                    {team.name}
                  </h2>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    {team.members.length} member{team.members.length === 1 ? "" : "s"}
                    {team.pastMemberCount > 0 && ` · ${team.pastMemberCount} past`}
                  </span>
                </div>

                <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                  Lead: {team.leadName ?? <span style={{ color: "var(--ac-warn)" }}>nobody</span>}
                </p>

                {editable && (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <div className="min-w-[150px] flex-1">
                      <span className={labelClass}>Set lead</span>
                      <SearchSelect
                        label="Set lead"
                        value={team.leadId ?? ""}
                        onChange={(staffId) => {
                          // A native select only fired on a change; re-picking the lead is not one.
                          if (staffId === (team.leadId ?? "")) return;
                          ask({
                            title: `Set the lead of ${team.name}`,
                            detail: staffId
                              ? `${staff.find((p) => p.staffId === staffId)?.name} becomes the lead.`
                              : "The team is left with no lead.",
                            confirmLabel: "Set lead",
                            tone: "normal",
                            run: (reason) => actions.setLead(form({ teamId: team.teamId, staffId, reason })),
                          });
                        }}
                        options={[...personOptions(staff), { value: "", label: "Nobody", pinned: true }]}
                        placeholder="Nobody"
                        searchPlaceholder={`Search ${staff.length} people by name`}
                        className={inputClass}
                        menuClassName={AC_MENU}
                      />
                    </div>
                  </div>
                )}

                <ul className="mt-3 space-y-1">
                  {team.members.length === 0 && (
                    <li style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      Nobody on this team yet.
                    </li>
                  )}
                  {team.members.map((member) => (
                    <li
                      key={member.membershipId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] px-2 py-1.5"
                      style={{ background: "var(--ac-surface-2)" }}
                    >
                      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
                        {member.name}
                        <span style={{ color: "var(--ac-ink-3)" }}>
                          {" "}
                          · {member.role} · since {member.joinedAt}
                        </span>
                      </span>
                      {editable && (
                        <button
                          type="button"
                          onClick={() =>
                            ask({
                              title: `Remove ${member.name} from ${team.name}`,
                              detail:
                                "The membership is ended and dated, not deleted — the team's history is kept.",
                              confirmLabel: "End membership",
                              tone: "danger",
                              run: (reason) =>
                                actions.endMembership(
                                  form({ membershipId: member.membershipId, reason }),
                                ),
                            })
                          }
                          className={dangerButton}
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>

                {editable && notOnTeam.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <div className="min-w-[150px] flex-1">
                      <span className={labelClass}>Add someone</span>
                      <SearchSelect
                        label="Add someone"
                        value={picks[team.teamId] ?? ""}
                        onChange={(staffId) => setPicks((current) => ({ ...current, [team.teamId]: staffId }))}
                        options={personOptions(notOnTeam)}
                        placeholder="Choose a person…"
                        searchPlaceholder={`Search ${notOnTeam.length} people by name`}
                        className={inputClass}
                        menuClassName={AC_MENU}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!picks[team.teamId]}
                      onClick={() => {
                        const staffId = picks[team.teamId]!;
                        const person = staff.find((candidate) => candidate.staffId === staffId);
                        ask({
                          title: `Add ${person?.name ?? "them"} to ${team.name}`,
                          detail: "Membership is dated from today.",
                          confirmLabel: "Add to team",
                          tone: "normal",
                          run: (reason) =>
                            actions.addMember(
                              form({ teamId: team.teamId, staffId, role: "member", reason }),
                            ),
                        });
                      }}
                      className={primaryButton}
                    >
                      Add
                    </button>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ReasonDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        detail={pending?.detail}
        confirmLabel={pending?.confirmLabel ?? "Confirm"}
        tone={pending?.tone ?? "normal"}
        error={dialogError}
        busy={busy}
        onCancel={() => {
          setPending(null);
          setDialogError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}

/** The level goes under the name, so search matches it too ("Senior Admin"). */
const personOptions = (people: Array<{ staffId: string; name: string; level: string }>) =>
  people.map((person) => ({ value: person.staffId, label: person.name, hint: person.level }));

const inputClass =
  "w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const labelClass = "mb-1 block text-[length:var(--ac-text-xs)] font-semibold text-[var(--ac-ink-2)]";
const primaryButton =
  "rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40";
const dangerButton =
  "shrink-0 rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] px-2 py-1 text-[length:var(--ac-text-xs)] font-bold text-[var(--ac-danger)] hover:bg-[var(--ac-danger-50)]";
