-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DemoBookingStatus" ADD VALUE 'no_show';
ALTER TYPE "DemoBookingStatus" ADD VALUE 'rescheduled';

-- AlterTable
ALTER TABLE "DemoBooking" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "noShowAt" TIMESTAMP(3),
ADD COLUMN     "reminder1SentAt" TIMESTAMP(3),
ADD COLUMN     "reminder24SentAt" TIMESTAMP(3),
ADD COLUMN     "rescheduledFromId" TEXT;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "giveBackAt" TIMESTAMP(3),
ADD COLUMN     "handedFromId" TEXT;

-- AlterTable
ALTER TABLE "WorkItem" ADD COLUMN     "giveBackAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "href" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "subjectType" TEXT,
    "subjectId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_staffId_readAt_createdAt_idx" ON "Notification"("staffId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_subjectType_subjectId_idx" ON "Notification"("subjectType", "subjectId");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE INDEX "Lead_giveBackAt_idx" ON "Lead"("giveBackAt");

-- CreateIndex
CREATE INDEX "WorkItem_giveBackAt_idx" ON "WorkItem"("giveBackAt");

-- AddForeignKey
ALTER TABLE "DemoBooking" ADD CONSTRAINT "DemoBooking_rescheduledFromId_fkey" FOREIGN KEY ("rescheduledFromId") REFERENCES "DemoBooking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_handedFromId_fkey" FOREIGN KEY ("handedFromId") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

