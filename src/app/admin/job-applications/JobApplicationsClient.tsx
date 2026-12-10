"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Edit3, ExternalLink, FileText, Mail, Phone } from "lucide-react";
import {
  CancelButton,
  CrudToast,
  DeleteIconButton,
  FieldLabel,
  FormSaveButton,
  SelectInput,
  TextArea,
  useCrudForm,
} from "../_components/CmsCrudShell";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { RevealField } from "../_ui/RevealField";

type ApplicationItem = {
  id: string;
  jobId: string | null;
  jobTitleSnapshot: string;
  status: string;
  firstName: string;
  lastName: string;
  /** The address, or its masked form when the page was told `contactVisible: false`. */
  email: string;
  phone: string | null;
  currentLocation: string | null;
  currentRole: string | null;
  experienceYears: number | null;
  noticePeriod: string | null;
  /** Absent unless the page was told `payVisible`: expected pay is money. */
  expectedCompensation?: string | null;
  linkedInUrl: string | null;
  portfolioUrl: string | null;
  resumeUrl: string | null;
  resumeFilename: string | null;
  photoUrl: string | null;
  photoFilename: string | null;
  answersJson: unknown;
  adminNotes: string | null;
  createdAt: string;
  job: { slug: string; title: string; department: string } | null;
  /**
   * The demand-desk row for this application, or null when it never reached
   * one. Resolved on the server from `Lead(sourceType, sourceId)`.
   */
  lead: { leadId: string; stage: string; owner: string | null; closed: boolean } | null;
};

const STAGE_LABELS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  demo: "Demo booked",
  won: "Won",
  lost: "Lost",
};

/** `Object.hasOwn`: `Lead.stage` is a free-text column, not an enum. */
function stageLabel(stage: string): string {
  return Object.hasOwn(STAGE_LABELS, stage) ? STAGE_LABELS[stage]! : stage;
}

const STATUS_OPTIONS = [
  { value: "received", label: "Received" },
  { value: "reviewing", label: "Reviewing" },
  { value: "shortlisted", label: "Shortlisted" },
  { value: "rejected", label: "Rejected" },
  { value: "hired", label: "Hired" },
  { value: "withdrawn", label: "Withdrawn" },
];

function statusClass(status: string) {
  if (status === "shortlisted" || status === "hired") return "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]";
  if (status === "rejected" || status === "withdrawn") return "bg-[var(--ac-danger-50)] text-[var(--ac-danger)]";
  if (status === "reviewing") return "bg-[var(--ac-azure-50)] text-[var(--ac-azure-600)]";
  return "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]";
}

function answerText(answersJson: unknown, key: "availability") {
  if (!answersJson || typeof answersJson !== "object") return null;
  const value = (answersJson as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function externalHref(value: string) {
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

export function JobApplicationsClient({
  items,
  contactVisible,
  payVisible,
}: {
  items: ApplicationItem[];
  /** False: `email` and `phone` arrive masked and each gets a reason-gated reveal. */
  contactVisible: boolean;
  /** False: the viewer lacks money.view, so there is no Compensation line at all. */
  payVisible: boolean;
}) {
  const router = useRouter();
  const { toast, busy, submit } = useCrudForm<ApplicationItem>("/admin/api/job-applications", router);
  const [editing, setEditing] = useState<ApplicationItem | null>(null);
  const [deleting, setDeleting] = useState<ApplicationItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function confirmDelete(reason: string) {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/admin/api/job-applications/${deleting.id}/`, {
        method: "DELETE",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setDeleteError(body?.error ?? `Delete failed (${res.status}). Nothing was removed.`);
        return;
      }
      setDeleting(null);
      router.refresh();
    } catch {
      setDeleteError("The server could not be reached. Nothing was removed.");
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <CrudToast toast={toast} />

      <ReasonDialog
        open={deleting !== null}
        title={deleting ? `Delete ${deleting.firstName} ${deleting.lastName}'s application` : ""}
        detail="Removes the application, its notes and its link to the demand desk. This cannot be undone; the reason goes on the audit row."
        confirmLabel="Delete application"
        requireTyped="DELETE"
        error={deleteError}
        busy={deleteBusy}
        onCancel={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
      />

      {editing && (
        <form
          onSubmit={(event) =>
            submit(event, {
              method: "PATCH",
              id: editing.id,
              transform: (data) => ({
                status: data.status,
                adminNotes: typeof data.adminNotes === "string" ? data.adminNotes : null,
              }),
            }).then((res) => {
              if (res) setEditing(null);
            })
          }
          className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5"
        >
          <h3 className="mb-4 text-sm font-black uppercase tracking-[0.18em] text-[var(--ac-ink-2)]">
            Review {editing.firstName} {editing.lastName}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              <FieldLabel>Status</FieldLabel>
              <SelectInput name="status" defaultValue={editing.status} options={STATUS_OPTIONS} />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Admin notes</FieldLabel>
              <TextArea name="adminNotes" defaultValue={editing.adminNotes ?? ""} rows={5} />
            </label>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <FormSaveButton busy={busy} label="Save review" />
            <CancelButton onClick={() => setEditing(null)} />
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--ac-line)] p-12 text-center text-sm font-bold text-[var(--ac-ink-3)]">
          No job applications yet.
        </div>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => {
            const name = `${item.firstName} ${item.lastName}`;
            const availability = answerText(item.answersJson, "availability");
            return (
              <li key={item.id} className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-4">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="flex min-w-0 gap-3">
                    {item.photoUrl && (
                      <Link
                        href={item.photoUrl}
                        target="_blank"
                        className="relative mt-0.5 size-14 shrink-0 overflow-hidden rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)]"
                      >
                        <Image src={item.photoUrl} alt={name} fill sizes="56px" className="object-cover" unoptimized />
                      </Link>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-black text-[var(--ac-ink)]">{name}</h3>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] ${statusClass(
                            item.status,
                          )}`}
                        >
                          {item.status}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-bold text-[var(--ac-ink-2)]">
                        {item.job?.title ?? item.jobTitleSnapshot}
                        {item.job ? ` - ${item.job.department}` : ""}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-4 text-xs font-bold text-[var(--ac-ink-2)]">
                        {contactVisible ? (
                          <a href={`mailto:${item.email}`} className="inline-flex items-center gap-1.5 hover:text-[var(--ac-ok)]">
                            <Mail className="size-3.5" /> {item.email}
                          </a>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <Mail className="size-3.5" aria-hidden />
                            <RevealField
                              masked={item.email}
                              subjectType="jobApplication"
                              subjectId={item.id}
                              field="email"
                              label={`${name}'s email`}
                            />
                          </span>
                        )}
                        {item.phone &&
                          (contactVisible ? (
                            <a href={`tel:${item.phone}`} className="inline-flex items-center gap-1.5 hover:text-[var(--ac-ok)]">
                              <Phone className="size-3.5" /> {item.phone}
                            </a>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <Phone className="size-3.5" aria-hidden />
                              <RevealField
                                masked={item.phone}
                                subjectType="jobApplication"
                                subjectId={item.id}
                                field="phone"
                                label={`${name}'s phone number`}
                              />
                            </span>
                          ))}
                        {/* Fixed locale and zone: a bare toLocaleDateString() renders the server's format, then the browser's, and hydration fails. */}
                        <span>
                          Applied{" "}
                          {new Date(item.createdAt).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" })}
                        </span>
                      </div>

                      {/* The same person, on the queue that owns the clock.
                          An application with no lead is said outright rather
                          than rendered as an absent chip nobody would miss. */}
                      <p className="mt-2 text-xs font-bold text-[var(--ac-ink-2)]">
                        {item.lead ? (
                          /* The filter, not just `?focus=`: the desk resolves
                             `focus` against the rows on the page it lands on,
                             so on its own it can open a 50-row queue with
                             somebody else's lead selected. Scoping to job
                             applications guarantees the row is in the set. */
                          <Link
                            href={`/admin/demand?f=sourceType:is:JobApplication&focus=${encodeURIComponent(item.lead.leadId)}`}
                            className="underline hover:text-[var(--ac-navy-500)]"
                          >
                            Demand desk: {stageLabel(item.lead.stage)}
                            {item.lead.owner ? ` — ${item.lead.owner}` : " — unassigned"}
                            {item.lead.closed ? " (closed)" : ""}
                          </Link>
                        ) : (
                          <span className="text-[var(--ac-ink-3)]">Not on the demand desk</span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {item.resumeUrl && (
                      <Link
                        href={item.resumeUrl}
                        target="_blank"
                        className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                      >
                        <FileText className="size-3.5" /> Resume
                      </Link>
                    )}
                    {item.photoUrl && (
                      <Link
                        href={item.photoUrl}
                        target="_blank"
                        className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                      >
                        <FileText className="size-3.5" /> Photo
                      </Link>
                    )}
                    {item.job?.slug && (
                      <Link
                        href={`/jobs/${item.job.slug}`}
                        target="_blank"
                        className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                      >
                        <ExternalLink className="size-3.5" /> Role
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditing(item)}
                      className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                    >
                      <Edit3 className="size-3.5" /> Review
                    </button>
                    <DeleteIconButton
                      onClick={() => {
                        setDeleteError(null);
                        setDeleting(item);
                      }}
                    />
                  </div>
                </div>

                <div className="mt-5 grid gap-4 text-sm md:grid-cols-2">
                  <div className="space-y-2 text-[var(--ac-ink-2)]">
                    <p>
                      <span className="font-black text-[var(--ac-ink-3)]">Location:</span> {item.currentLocation ?? "Not shared"}
                    </p>
                    <p>
                      <span className="font-black text-[var(--ac-ink-3)]">Current role:</span> {item.currentRole ?? "Not shared"}
                    </p>
                    <p>
                      <span className="font-black text-[var(--ac-ink-3)]">Experience:</span>{" "}
                      {item.experienceYears !== null ? `${item.experienceYears} years` : "Not shared"}
                    </p>
                    <p>
                      <span className="font-black text-[var(--ac-ink-3)]">Notice:</span> {item.noticePeriod ?? "Not shared"}
                    </p>
                    {payVisible && (
                      <p>
                        <span className="font-black text-[var(--ac-ink-3)]">Compensation:</span>{" "}
                        {item.expectedCompensation ?? "Not shared"}
                      </p>
                    )}
                    {item.linkedInUrl && (
                      <p>
                        <a
                          href={externalHref(item.linkedInUrl)}
                          target="_blank"
                          className="font-black text-[var(--ac-ok)] hover:text-[var(--ac-warn)]"
                        >
                          LinkedIn
                        </a>
                      </p>
                    )}
                    {item.portfolioUrl && (
                      <p>
                        <a
                          href={externalHref(item.portfolioUrl)}
                          target="_blank"
                          className="font-black text-[var(--ac-ok)] hover:text-[var(--ac-warn)]"
                        >
                          Portfolio
                        </a>
                      </p>
                    )}
                  </div>
                  <div className="space-y-3 text-sm leading-6 text-[var(--ac-ink-2)]">
                    {availability && (
                      <div>
                        <p className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">Availability</p>
                        <p className="mt-1 whitespace-pre-wrap">{availability}</p>
                      </div>
                    )}
                    {item.adminNotes && (
                      <div className="rounded-md border border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] p-3">
                        <p className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ok)]">Admin notes</p>
                        <p className="mt-1 whitespace-pre-wrap text-[var(--ac-ok)]">{item.adminNotes}</p>
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
