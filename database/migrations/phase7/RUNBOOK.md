# The `Thread` migration — six steps, each with its verification and its rollback

The §5.4 migration, as actually built. This is the operational half of Phase 7:
what to run, what proves it worked, and how to undo it.

Read the rollback column **before** running the step above it. Three of the six
rollbacks stop being available once the next step has run.

---

## Where this is right now

| Step | State |
|---|---|
| 1 — add the tables | **Done.** Applied and verified |
| 2 — backfill | **Done.** 4 threads, 8 participants, 2 messages, zero drift |
| 3 — dual-write | **Built, not yet exercised.** Clock starts at deploy — see below |
| 4 — flip reads | **Built, not engaged.** Needs step 3's seven days first |
| 5 — stop dual-write | **Procedure only.** Needs a thread-native write path first — see below |
| 6 — drop `Conversation` | **SQL prepared, not run.** Earliest date is 90 days after step 5 |

---

## Step 1 — add `Thread`, `ThreadParticipant`, `Message.threadId`

```bash
node scripts/apply-migration.mjs database/migrations/phase7/001-threads.sql --dry-run
node scripts/apply-migration.mjs database/migrations/phase7/001-threads.sql
```

**Verify** — the schema diff is additive only. Two new tables, one new nullable
column. Nothing dropped, nothing retyped.

**Rollback** — `DROP TABLE "ThreadParticipant"; DROP TABLE "Thread"; ALTER TABLE
"Message" DROP COLUMN "threadId";` Safe at this point and only at this point:
after step 2 those tables hold the only copy of the participant roles.

---

## Step 2 — backfill

One `Thread` per `Conversation`, two `ThreadParticipant` rows, `Message.threadId`
set.

**Verify**

```bash
npx tsx --tsconfig tsconfig.scripts.json scripts/threads/verify.ts
```

Thread count = conversation count; participant count = 2× that; per-thread
message count and a SHA-256 over concatenated `(id, body, createdAt,
attachmentUrl, replyToId)` match the source exactly.

The hash is the point. Equal row counts with unequal content is the failure
mode a count-only check passes, and it is the hardest one to trace back later.

**Rollback** — truncate the two tables and `UPDATE "Message" SET "threadId" =
NULL`. The backfill upserts on `Thread.conversationId`, so re-running it
corrects rows rather than duplicating them; a partial backfill does not need to
be undone before being retried.

---

## Step 3 — dual-write · **where we are**

Every conversation write also writes a thread, inside the same transaction.
Four call sites, all in `src/lib/chat/service.ts`, all delegating to
`src/lib/threads/dual-write.ts`.

**Verify** — `verify.ts` shows zero drift on **seven consecutive days of real
traffic**. The last three words are the whole point, and an earlier draft of
this file left them out.

The verifier is green today, and that green measures the backfill, not
dual-write: Phase 7 is undeployed, so the live site runs code with no mirror
in it, and no message has been sent on this platform since 19 October anyway.
Dual-write has not had the opportunity to be wrong. Seven green days on an
idle system is a clean result measuring nothing.

**The clock starts the day Phase 7 deploys.** Run the verifier once
immediately after that deploy — the Thread tables exist in production while
the deployed code does not know about them, so any message sent in the gap
landed with `threadId: null` and is real drift to repair. Then daily; a single
red day resets the count to zero.

**Daily is automatic.** `sweepThreadVerify` (`src/lib/threads/verify-sweep.ts`)
runs the same queries on the server once a night, on the first automation tick
after 02:00 IST, and writes one audit row per night:
`/admin/logs/audit/?q=threads.verify` lists `threads.verify.clean`,
`threads.verify.drift` or `threads.verify.failed` against `ThreadMigration ·
<IST date>`. Leads and owners are notified of drift (urgent), of a night that
could not run, and of the seventh clean night in a row. A night with no row
(the box was down) breaks the streak, the same as drift. The script is still
the way to see every drifting row on demand.

Two things that used to make the gate unreachable, both now fixed, both worth
knowing because they would look like real drift:

- A staff member using the inbox's **Join** button added a third participant,
  which the verifier counted as drift. It now counts only `student` and `tutor`
  roles.
- **Deleting an account** cascaded away a `ThreadParticipant` and left the
  thread short of two. Same fix.

**Rollback** — stop calling the mirror functions. `Conversation` is still
authoritative and nothing reads `Thread`, so this is a deploy, not a data
operation. Drift becomes irrelevant rather than needing repair.

---

## Step 4 — flip reads to `Thread`, keep dual-write

One config value: the GitHub repository **variable** `THREADS_READ_SOURCE`
(Settings → Secrets and variables → Actions → Variables; not a secret).

1. Set `THREADS_READ_SOURCE` to `thread`.
2. Run the deploy workflow (Actions → "Deploy IB Gram to CloudPanel VPS" →
   Run workflow, `rollback` unticked). The deploy step forwards it to every process; nothing else reads
   it.

Not `.env` on the server: production's environment is rebuilt from the deploy
step on every release, so a hand edit there is ignored, then wiped.

**Do not set this until step 3 has been clean for seven consecutive days** —
seven `threads.verify.clean` rows in a row; the seventh notifies leads and
owners.

**What it does.** `listConversations` and `getConversation` delegate to
`src/lib/threads/reads.ts`, which reads `Thread` and `ThreadParticipant`.
Writes are unchanged — dual-write continues, so `Conversation` stays complete
and current. A tutoring thread keeps its conversation's id on the dashboards in
both modes, because every write, the stream and every `?c=` link still use it
(pinned by `src/lib/threads/__tests__/read-flip-ids.test.ts`), so open tabs and
links survive the flip and the rollback.

**The flag is not sufficient on its own, by design.** `threadsAreAuthoritative()`
also checks the table exists, because the combination of "flag set" and
"migration not applied" writes a message to `Conversation`, skips the mirror as
designed, reads from `Thread`, and finds nothing. Every message sends and then
vanishes, with a healthy log on every side. `.env` files travel between
environments, so this is one copy away from happening. Pinned by
`src/lib/threads/__tests__/read-parity.test.ts`.

**Verify**

- Before engaging: `npx vitest run src/lib/threads/__tests__/read-parity.test.ts`
  asserts both paths return **identical** rows from one fixture — including the
  unread count, which is the number nobody notices going wrong.
- After engaging: unread counts and error rate unchanged for seven days. Open a
  thread as a student and as a tutor; check the badge matches what it was.

**Rollback** — delete the `THREADS_READ_SOURCE` variable (or set it to anything
else) and run the deploy workflow again. One config value, no data operation.
The old code path was never edited, which is why this works; an unset or
misspelled value reads from `Conversation`, which is the safe direction.

If it cannot wait for a build, on the VPS, one app at a time so the rest keep
serving (`pm2 ls` lists every `ibgram-nextjs-N`):

```bash
THREADS_READ_SOURCE=conversation pm2 restart ibgram-nextjs --update-env
THREADS_READ_SOURCE=conversation pm2 restart ibgram-nextjs-2 --update-env
```

Then delete the repository variable anyway, or the next deploy flips reads
back to `Thread`.

---

## Step 5 — stop dual-write, `Conversation` becomes read-only

**Not built, and deliberately not faked.** What exists is this procedure and
the reason it is a procedure.

Stopping dual-write means writes have to land in `Thread` **natively** — today
every write goes to `Conversation` first and is mirrored. A config flag that
stopped the mirror without that work would not make `Thread` authoritative; it
would make new messages invisible to a read path that has no other source. So
there is no such flag. A switch whose only effect is to break messaging is
worse than no switch.

**The work it needs**, in `src/lib/chat/service.ts`: `openConversation`,
`postMessage`, `postAttachment`, `postMeet` and `setConversationStatus` each
create or update `Thread`/`ThreadParticipant` rows directly, with
`Conversation` writes removed. The read path those writes feed already exists
and is tested, which is the half that is done.

**Earliest date.** Seven days after step 4 engages, at the earliest. There is
no benefit to rushing it: dual-write costs one extra write per message.

**Verify** — a final clean `verify.ts`, then confirm no new `Conversation` rows
appear while messages are still being sent.

**Rollback** — resume dual-write from the `Thread` side, which means a
reverse-mirror written for the purpose. This is the first rollback in the list
that is not free, and it is the reason step 6 waits 90 days.

---

## Step 6 — after 90 days, drop `Conversation`

```bash
# NOT BEFORE: 90 days after step 5 completes.
node scripts/apply-migration.mjs database/migrations/phase7/003-drop-conversation.sql --dry-run
```

The SQL is written and committed. It will not run: `scripts/apply-migration.mjs`
refuses `DROP TABLE` and `DROP COLUMN`, deliberately, and that guard was probed
with six destructive statements and held. Dropping these needs a human at
`psql` with a verified backup in hand — which is the correct amount of friction
for an irreversible operation on the table that holds every message this
business has ever sent.

Revision 1 of the plan dropped `Conversation` at step 5. That was wrong. Losing
a message is unrecoverable, and ninety days of a read-only table costs nothing.

**Verify** — a full backup exists and has been **restored somewhere** to prove
it restores. An untested backup is a hope.

**Rollback** — restore from that backup. There is no other rollback. This is
the only step in the list where getting it wrong is permanent.

---

## The one thing that is not in this file

SSE behind production nginx. `src/app/api/threads/stream/route.ts` sets
`X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`, and
`__tests__/stream-headers.test.ts` pins them. But the CloudPanel proxy has
stripped the `Connection` header on this platform before and broke a live
feature, and no local test can see that. Open `/admin/conversations` on the
deployed site and confirm a message arrives without a refresh — that check
belongs on deploy day, and it is in `afterdeploytask.md`.
