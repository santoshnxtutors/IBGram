-- Student S4/S5/S6: message safety, a parent paying for a child, and when a
-- family may be called.
--
-- Additive only. Two new tables, six new nullable columns. Nothing existing
-- is altered or dropped, so every row keeps meaning exactly what it meant.

-- ===========================================================================
-- 1. MessageReport — "report a message", and the escalation to ops
-- ===========================================================================
--
-- studentplan §S4: "Safety — report a message, block, and an escalation
-- straight to ops." None of the three existed. On a platform where adults
-- message minors, "report this" is not a feature to schedule for later.
--
-- The report row is the record. Escalation does NOT live here: the action
-- that creates a report also writes an EventLog row, and the existing
-- NotificationRule routing decides who in ops hears about it — the same
-- indirection the homework flow uses, so this table never needs to know who
-- ops are this month.
--
-- The reported text is NOT copied in. If the sender unsends the message,
-- `Message.deletedAt` is set and the body is kept, so the evidence survives
-- without this table becoming a second store of possibly-abusive content.

CREATE TABLE IF NOT EXISTS "MessageReport" (
    "id"           TEXT NOT NULL,
    "messageId"    TEXT NOT NULL,
    "reporterId"   TEXT NOT NULL,
    -- "harassment" | "inappropriate" | "contact-sharing" | "spam" | "other"
    "reason"       TEXT NOT NULL,
    "note"         TEXT,
    -- "open" | "actioned" | "dismissed"
    "status"       TEXT NOT NULL DEFAULT 'open',
    "resolvedAt"   TIMESTAMP(3),
    "resolvedById" TEXT,
    -- What was done, in words. A resolution nobody can read back is a
    -- resolution nobody can audit.
    "resolution"   TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MessageReport_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MessageReport_reason_check"
        CHECK ("reason" IN ('harassment', 'inappropriate', 'contact-sharing', 'spam', 'other')),
    CONSTRAINT "MessageReport_status_check"
        CHECK ("status" IN ('open', 'actioned', 'dismissed')),
    -- "other" with no explanation is a report ops cannot act on.
    CONSTRAINT "MessageReport_other_needs_note"
        CHECK ("reason" <> 'other' OR length(btrim(coalesce("note", ''))) > 0),
    -- Closed means stamped. An "actioned" report with no date and no word on
    -- what was done is indistinguishable from one somebody clicked by mistake.
    CONSTRAINT "MessageReport_resolved_stamped"
        CHECK ("status" = 'open' OR ("resolvedAt" IS NOT NULL AND length(btrim(coalesce("resolution", ''))) > 0)),
    CONSTRAINT "MessageReport_messageId_fkey" FOREIGN KEY ("messageId")
        REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MessageReport_reporterId_fkey" FOREIGN KEY ("reporterId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One report per person per message. Pressing Report twice is one report,
-- and a queue that shows the same complaint twice gets triaged as two.
CREATE UNIQUE INDEX IF NOT EXISTS "MessageReport_messageId_reporterId_key"
  ON "MessageReport" ("messageId", "reporterId");
-- The ops queue: open reports, oldest first.
CREATE INDEX IF NOT EXISTS "MessageReport_status_createdAt_idx"
  ON "MessageReport" ("status", "createdAt");

-- ===========================================================================
-- 2. UserBlock — "block"
-- ===========================================================================
--
-- One-directional, like every messaging product: A blocking B stops B
-- reaching A, and says nothing to B. Telling the blocked party is how a block
-- becomes an escalation.
--
-- A block between a student and their CURRENT tutor is allowed — a child who
-- feels unsafe must not be told "you can't block your own tutor" — and the
-- action that creates one also raises a report, because a family blocking the
-- person teaching their child is something ops must see on the same day.

CREATE TABLE IF NOT EXISTS "UserBlock" (
    "id"        TEXT NOT NULL,
    "blockerId" TEXT NOT NULL,
    "blockedId" TEXT NOT NULL,
    "reason"    TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserBlock_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserBlock_not_self" CHECK ("blockerId" <> "blockedId"),
    CONSTRAINT "UserBlock_blockerId_fkey" FOREIGN KEY ("blockerId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UserBlock_blockedId_fkey" FOREIGN KEY ("blockedId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "UserBlock_blockerId_blockedId_key"
  ON "UserBlock" ("blockerId", "blockedId");
-- The send path asks "has the recipient blocked me" — keyed the other way.
CREATE INDEX IF NOT EXISTS "UserBlock_blockedId_idx" ON "UserBlock" ("blockedId");

-- ===========================================================================
-- 3. payerUserId — a parent paying for a child
-- ===========================================================================
--
-- studentplan §S5: "Parent paying for a student — parent's card, student's
-- package, one receipt, both notified."
--
-- Every money row had ONE party, `studentId`, which did two jobs: who the
-- lessons are for, and who paid. For a family those are different people, and
-- collapsing them means either the package lands on the parent's account (the
-- child cannot see their own lessons) or the receipt goes to the child (the
-- parent has no record of paying).
--
-- So `studentId` keeps its meaning — the BENEFICIARY — and `payerUserId` is
-- added beside it. Null means the student paid for themselves, which is every
-- row written so far: no backfill needed, and none of them changes meaning.
--
-- No foreign key on purpose, matching `TuitionPackage.assignedById` and
-- `StudioEvent.actorUserId`: a payer who later erases their account must not
-- take a child's paid-for lessons with them, and a SET NULL would silently
-- re-attribute a parent's payment to the child.

ALTER TABLE "TuitionPackage" ADD COLUMN IF NOT EXISTS "payerUserId" TEXT;
ALTER TABLE "Payment"        ADD COLUMN IF NOT EXISTS "payerUserId" TEXT;
ALTER TABLE "Invoice"        ADD COLUMN IF NOT EXISTS "payerUserId" TEXT;

-- "what have I paid for" on a parent's payments page.
CREATE INDEX IF NOT EXISTS "TuitionPackage_payerUserId_idx" ON "TuitionPackage" ("payerUserId");
CREATE INDEX IF NOT EXISTS "Payment_payerUserId_idx"        ON "Payment" ("payerUserId");
CREATE INDEX IF NOT EXISTS "Invoice_payerUserId_idx"        ON "Invoice" ("payerUserId");

-- ===========================================================================
-- 4. The contact window — "don't call before 4pm"
-- ===========================================================================
--
-- studentplan §S6 lists language, timezone and contact window as the three
-- preferences. Ops DO phone these families, which is why the plan put this
-- here — a preference no ops screen honours is a promise the platform breaks
-- on the first call.
--
-- The timezone column is not optional, and it is the part that is easy to
-- miss. There is no student timezone anywhere in the schema (the dashboard
-- derives it in the browser), so "16:00" alone would be read by an operator
-- in India as 4pm IST — which for a family in Dubai is 2:30pm, the exact call
-- they asked not to receive.

ALTER TABLE "StudentProfile" ADD COLUMN IF NOT EXISTS "contactFrom"     TEXT;
ALTER TABLE "StudentProfile" ADD COLUMN IF NOT EXISTS "contactUntil"    TEXT;
ALTER TABLE "StudentProfile" ADD COLUMN IF NOT EXISTS "contactTimezone" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StudentProfile_contact_window_check') THEN
    ALTER TABLE "StudentProfile" ADD CONSTRAINT "StudentProfile_contact_window_check" CHECK (
      -- All three, or none: a window with no zone is the bug described above.
      (("contactFrom" IS NULL) = ("contactUntil" IS NULL))
      AND (("contactFrom" IS NULL) = ("contactTimezone" IS NULL))
      AND ("contactFrom"  IS NULL OR "contactFrom"  ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
      AND ("contactUntil" IS NULL OR "contactUntil" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
      AND ("contactFrom"  IS NULL OR "contactFrom" < "contactUntil")
    );
  END IF;
END
$$;
