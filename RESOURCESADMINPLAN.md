# IBGram Resources: admin panel plan

| | |
|---|---|
| **Owner** | Ajay Vatsyayan |
| **Developer** | Santosh Sharma |
| **Version** | 1.0 — 16 Dec 2026 |
| **Status** | Planning only. Depends on the student-facing product in `RESOURCESDEVELOPPLAN.md` existing first |
| **Phase order** | **Last phase**, per the owner's explicit instruction: build the student product, prove the content pipeline works by hand, then build the admin surface that manages it at scale |

This file is a companion to `RESOURCESDEVELOPPLAN.md`. Section numbers below pick up where that file's section 10 left a placeholder.

---

## 0. Why this is last, and what "last" actually means here

The instruction behind this file was specific: *"in admin pannel there will be resources section too for this to capture this all noe this will be last phase liek resorurces adminpla,md."*

"Last" doesn't mean "skip it" or "figure it out later with no plan" — it means **the admin surface is designed in full now, so the student-facing engine is built against a schema and a capability model that already anticipates it**, but the admin *screens themselves* aren't built until there's real content to manage. Building the admin UI before Quadratics exists would mean building CRUD screens for an empty table — there's nothing to test the UX against, and the shape of "what a reviewer needs to see" is only knowable once a real question has gone through Draft → Checked → Approved → Published by a real person.

Concretely, "last phase" means:

- The **data model** (`ResQuestionLog`, status fields, audit fields) is designed now, in `RESOURCESDEVELOPPLAN.md` section 13, and included in the additive schema from day one — retrofitting audit fields onto a table that already has live student data is much more painful than including them from the start.
- The **capability additions** (section 2 below) are decided now, so the first PR that touches `capabilities.ts` gets it right once.
- The **admin screens themselves** (Tree, Questions, Editor, Import, Review queue, Access, Reports, Audit log) are built once Phase 1 of the student product is live and Quadratics content needs a real home to be managed from — not before.

---

## 1. What exists today that this plugs into

Confirmed directly in the repository on 16 Dec 2026 — this is not an assumption, it's what was read:

- **The capability system is real and is at [`src/app/admin/_lib/capabilities.ts`](src/app/admin/_lib/capabilities.ts).** It is not a simple role list — it's a two-axis model: a **level ceiling** (`owner` L0, `lead` L1, `manager` L2, `operator`/`viewer` L3) that caps what's possible, and a **role** (`DEFAULT_ROLES`, e.g. "Content & SEO", "Senior Admin") that grants named capabilities within that ceiling, plus per-person grants/denies on top. `resolveAccess()` is the one function every gate in the admin panel calls.
- **Capabilities are grouped into modules** (`CAPABILITY_MODULES`) that drive the access-review screen's layout — `people`, `academics`, `admissions`, `teaching`, `messages`, `content`, `automation`, `system`, `finance`. A new Resources capability needs to land in one of these, or get its own module.
- **`content.edit` and `content.publish` already exist**, held today by the "Content & SEO" role and "Senior Admin." They gate blog, FAQ and homepage editing today.
- **The CRUD pattern is real**: `CmsCrudShell` plus `useCrudForm`/`CrudToast`/`ReasonDialog` ([`CmsCrudShell.tsx`](src/app/admin/_components/CmsCrudShell.tsx)) is what Blog, FAQs, Homepage and Job Applications admin screens are built on today. Resources' admin screens should be built the same way, not a new pattern.
- **`REASON_REQUIRED`** is a real set of capabilities that force a typed reason before the action runs (`access.manage`, `pii.reveal`, `money.approve`, `data.export`, etc.). Anything in Resources admin that's similarly consequential — revoking a student's paid access, unpublishing a live question — should go through the same `ReasonDialog` pattern, not a bare confirm click.
- **Audit exists as a real pattern** — `src/app/admin/_lib/audit.ts` and an `audit-logs` admin screen already exist for other admin actions. `ResQuestionLog` (proposed in `RESOURCESDEVELOPPLAN.md` section 13) should follow that existing audit shape rather than invent a new one — confirm the existing `audit.ts` shape before writing `ResQuestionLog`'s fields.

---

## 2. Capabilities: the actual decision, not left open

`RESOURCESDEVELOPPLAN.md` section 22 left this as an open question for Santosh. Here's the concrete recommendation, reasoned against the real system above, so it's a decision to confirm rather than a blank to fill:

**Add four new capabilities to `CAPABILITIES` in `capabilities.ts`:**

```ts
"resources.edit",     // create/edit nodes and questions, move status forward to "Checked"
"resources.review",   // approve a Checked question, or send it back with a note
"resources.publish",  // move Approved -> Published, or unpublish a live question
"resources.access",   // grant, extend or revoke a student's ResAccess row
```

**Why four and not reuse of `content.edit`/`content.publish`:** Resources has a real approval step (`Checked → Approved`, section 3 below) that blog posts and FAQs don't — someone can write and self-edit a blog post and publish it with just `content.edit` + `content.publish`. Resources needs a *second person* in the loop before publish (Ajay's sign-off, per `RESOURCESDEVELOPPLAN.md` rule 4), so collapsing edit and review into one capability would let one person do both steps alone, which breaks the "a computer and a person both check it" rule. A separate `resources.review` capability is what makes that separation enforceable rather than just a convention someone might skip under deadline pressure.

**Why `resources.access` is separate from the other three:** granting or revoking a student's paid access is a money-adjacent, student-facing action closer in kind to `leads.refund` or `pii.reveal` than to editing a question. It should sit in `REASON_REQUIRED` (a typed reason before access is granted or revoked), the same way refunds and PII reveals already do.

**Module placement:** add a new module to `CAPABILITY_MODULES`:

```ts
{
  id: "resources",
  label: "Resources (practice content)",
  capabilities: ["resources.edit", "resources.review", "resources.publish", "resources.access"],
}
```

A dedicated module over folding into `content` or `academics` because Resources straddles both (it's content, but it's also student-facing progress data) and a dedicated module keeps the access-review screen legible — a reviewer looking at someone's grants shouldn't have to guess whether a `content.edit` grant also means they can touch question banks.

**Role additions — who gets what by default:**

- **"Content & SEO" role** gains `resources.edit` (they already write content; question-writing is an extension of that).
- **A new role, "Resources Reviewer"**, holds `resources.review` and `resources.publish` only — this is most likely Ajay himself, or whoever he delegates sign-off to, and deliberately does **not** include `resources.edit`, so a reviewer reviewing their own work isn't possible through the role system (a person with both capabilities individually granted could still do it, but the default role shape doesn't invite it).
- **`resources.access`** stays ungranted by default on every role — like finance capabilities, it's named-grant-only, decided per person by whoever holds `access.manage`.

**This is a recommendation, not yet applied** — no `capabilities.ts` edit has been made. Confirm with Santosh before the first schema/capability PR, since this is exactly the kind of decision `RESOURCESDEVELOPPLAN.md` section 22 flagged as needing a human call, and getting the shape right in the first PR avoids a second migration-shaped change to the capability list later.

---

## 3. The content status pipeline (why review exists at all)

Carried forward from `RESOURCESDEVELOPPLAN.md`, stated precisely here because the admin screens are built directly around these four states:

```
Draft → Checked → Approved → Published
```

- **Draft**: anyone with `resources.edit` can create and edit freely. Not visible to students under any circumstance.
- **Checked**: the author has run it through the computer check (every numeric answer recomputed) and a second, blind solver has independently re-solved it. Still not visible to students.
- **Approved**: someone with `resources.review` has looked at a Checked question and signed off. A reviewer can instead send it back to Draft with a note — this is the "review queue" screen's core action.
- **Published**: someone with `resources.publish` has made it live. Only Published questions are ever eligible to be served to a paying student. A question can be unpublished (back to Approved, not deleted) if a mistake report proves it wrong.

**A mistake report never force-unpublishes.** Per `RESOURCESDEVELOPPLAN.md` section 10: a report sets the question to "Under review" as a flag, but it stays live and servable unless a human with `resources.publish` actively unpublishes it. This avoids a false report (or a student gaming the system) silently pulling a correct question out of a student's ladder mid-attempt.

---

## 4. Admin screens — the full design

Each screen below is designed against the real `CmsCrudShell` pattern and the real capability names from section 2. None of these are built yet — this is the design to build from once the student product is live.

### 4.1 Tree

- Shows both trees (content tree and skill tree) as an expandable nested list, not a flat table — this is exactly the kind of structure `RESOURCESDEVELOPPLAN.md` section 11.5 says needs a searchable-select pattern for any cross-tree reference (e.g. picking a `skillPath` while editing a question), reusing the existing shared SearchSelect component rather than a native `<select>` or a bespoke picker.
- Add, rename, reorder (drag or up/down), publish/unpublish a node. Each node: slug, SEO title, meta description, key ideas, Standard/Extended track, position, status.
- Gate: `resources.edit` for add/rename/reorder; `resources.publish` for publish/unpublish a node (publishing a node is a bigger blast radius than publishing one question under it — a published node with zero published questions under it should visibly warn, mirroring the thin-page `noindex` guard already planned in the SEO section).

### 4.2 Questions

- A dense data table — same shape as other admin list screens built on `CmsCrudShell` — filterable by subject, topic, rung, angle, criterion, status, author. Bulk move, bulk status change, bulk publish. Saved views (a filter combination a reviewer uses often, e.g. "my Checked items awaiting review").
- Gate: `resources.edit` to see and filter; bulk status-forward actions beyond Draft→Checked require the appropriate downstream capability per action (can't bulk-publish without `resources.publish`, even if you can bulk-edit).

### 4.3 Question editor

- Split view: fields on the left, a **live student preview** on the right rendered through the exact same `QuestionCard` component the student sees (not a re-implementation of it — literally importing the same component with mock data), so what the admin sees in preview is provably what a student would see, never an approximation that can drift from reality.
- A per-part **answer tester**: type a candidate answer, see the mark it would earn, using the same `marking.ts` functions the real server action uses — again, the same code path, not a parallel copy that could silently diverge.
- A visible "Computer check: ✓ recomputed" indicator, tied to the actual recomputation step, not a checkbox a person can tick by hand — this is a correctness-over-speed call: making this field editable by a human would let someone mark a question Checked without the computer check having actually run, which defeats the purpose of having it.
- Status stepper: Draft → Checked → Approved → Published, with each forward step gated by the capability from section 2, and each step's control simply absent (not just disabled) from the UI for someone who doesn't hold that capability — showing a disabled "Approve" button to someone who can never click it adds confusion with no benefit.

### 4.4 Import

- Upload a JSON file matching the format in `RESOURCESDEVELOPPLAN.md` section 14. **Dry run first, always** — shows new/changed/error counts, with every numeric answer recomputed as part of the dry run itself, before anything is written. Nothing is written to the database until a human explicitly confirms the dry-run result.
- Gate: `resources.edit` to run a dry run; the confirm-and-write step requires `resources.edit` too (import writes Draft-status rows only — it cannot publish, so it doesn't need the heavier capabilities).
- This is the mechanism that moves content out of code and into the database (`RESOURCESDEVELOPPLAN.md` section 14's "why" — the repo is public). Until this screen exists, content stays in `src/lib/resources/content/*.ts` as a deliberate, acknowledged interim state, not an oversight.

### 4.5 Review queue

- Lists Checked questions awaiting review, oldest first by default (so nothing sits forgotten), with a one-click "Approve" or "Send back" with a required note — the required note uses the same `ReasonDialog` component already used elsewhere for consequential actions, rather than a plain text box with no minimum.
- Gate: `resources.review`.

### 4.6 Access

- Grant, extend or revoke a student's `ResAccess` row (`userId`, `scope`, `validUntil`, `source`, `note`). Shows who currently has access and when it expires, as a searchable list (SearchSelect for the student picker, per the project-wide convention).
- **Every grant and every revoke requires a typed reason** — `resources.access` sits in `REASON_REQUIRED` (section 2), using the existing `ReasonDialog` pattern that `access.manage`, `pii.reveal` and the finance capabilities already use. This is not a new UX pattern to invent; it's reusing one that already exists and that admins are already used to.
- Gate: `resources.access`.

### 4.7 Reports

- Mistake reports (student-submitted), attempts per topic, pass rate per rung, the hardest questions (lowest average score), leads generated from Resources. Read-only.
- Gate: `resources.edit` or `resources.review` (whichever role is actually doing the day-to-day content work should see this without needing a separate grant — confirm which, in practice, once the review workflow has run for a few weeks and it's clear who actually looks at this screen).

### 4.8 Audit log

- Who changed what, when, old value → new value, with one-click restore of a prior question version. Built on the existing `audit.ts` pattern and the existing `audit-logs` admin screen's shape — **check that screen's current implementation before building this one**, so Resources' audit entries render inside the same existing audit-log UI rather than needing a second, parallel audit viewer.
- Gate: `resources.review` or above (an editor shouldn't need to see the full audit trail to do their job day to day; a reviewer or above plausibly does, for accountability).

---

## 5. What this does NOT include (deliberately, for now)

Per the ladder-of-laziness approach applied project-wide: nothing here is built speculatively ahead of real need.

- **No separate Resources-specific permission UI.** It's the same access-review screen every other capability already renders through — a new module in `CAPABILITY_MODULES` is all that's needed; no new screen.
- **No new CRUD framework.** `CmsCrudShell` already does this job for four other content types; Resources is a fifth, not a reason to build a sixth pattern.
- **No separate audit viewer.** Reuse the existing `audit-logs` screen.
- **No payment-provider integration in this phase.** `ResAccess.source = "payment"` is designed for in the schema (so the later webhook has somewhere to write), but the actual payment provider wiring is explicitly deferred to `RESOURCESDEVELOPPLAN.md` phase 2, pending the owner's pricing decision (section 22 there).

---

## 6. Build order for this phase, once it starts

1. Confirm the capability additions in section 2 with Santosh (and, if he wants, loop in Ajay given it affects who on the team can do what) — this is the one decision in this file that should be explicitly signed off before writing code, since changing a shipped capability list later means a second pass touching every role that referenced the old shape.
2. Add the four capabilities + the `resources` module to `capabilities.ts`, following the existing file's exact patterns (`LEVEL_CEILING` exclusions, `CAPABILITY_LABELS` entries, a `DEFAULT_ROLES` entry for "Resources Reviewer").
3. Build `ResQuestionLog` against the existing `audit.ts` shape.
4. Build Tree, then Questions, then the Editor (the one with the live-preview split view) — in that order, because each screen's data table needs the Tree to exist to filter by, and the Editor needes the Questions list to navigate from.
5. Build Import last among the content screens — it's the highest-leverage screen (it's what finally gets content out of the public repo) but also the one with the most validation surface, so it benefits from the Editor already existing to spot-check imported rows against.
6. Review queue, Access, Reports, Audit log can be built in parallel once the above exists, since each is largely independent of the others.


---

## Decision, 16 December 2026: no new capabilities

The first admin screen (`/admin/resources/`) reuses existing capabilities instead of adding `resources.*` ones: `content.edit` to see it and edit prices, `content.publish` to publish, unpublish or import, `students.edit` (with a reason of at least 8 characters, audited) to grant or revoke access by hand, and `money.view` for orders and revenue. Add dedicated capabilities only if a role ever needs Resources without the rest of Content.
