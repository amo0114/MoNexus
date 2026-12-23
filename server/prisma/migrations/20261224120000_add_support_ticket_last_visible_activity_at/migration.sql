-- AlterTable
ALTER TABLE "SupportTicket" ADD COLUMN "lastVisibleActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill buyer-visible activity strictly from public messages/events, falling back to createdAt.
UPDATE "SupportTicket" t
SET "lastVisibleActivityAt" = COALESCE(
  (
    SELECT MAX(m."createdAt")
    FROM "SupportTicketMessage" m
    WHERE m."ticketId" = t."id"
      AND m."visibility" = 'public'
  ),
  t."createdAt"
);
