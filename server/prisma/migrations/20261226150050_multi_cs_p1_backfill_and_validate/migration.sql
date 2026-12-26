-- Multi-CS P1 Migration 1b: independent zero-deprivation data backfill and non-blocking FK validation.
-- Runs separately from 1a so no AccessExclusiveLock is held during backfill UPDATEs or VALIDATE CONSTRAINT.

-- 1) Backfill active pre-sales human_active claims with current-tenure staff anchor
UPDATE "PreSalesConversation" c
SET "lastHandledByUserId" = c."claimedByUserId",
    "lastHandledStaffId" = (
        SELECT s."id"
        FROM "MerchantStaff" s
        WHERE s."merchantId" = c."merchantId"
          AND s."userId" = c."claimedByUserId"
          AND s."status" = 'active'
        LIMIT 1
    )
WHERE c."receptionStatus" = 'human_active'
  AND c."claimedByUserId" IS NOT NULL
  AND c."lastHandledByUserId" IS NULL;

-- 2) Backfill active after-sales human_active claims with current-tenure staff anchor
UPDATE "SupportTicket" t
SET "lastHandledByUserId" = t."claimedByUserId",
    "lastHandledStaffId" = (
        SELECT s."id"
        FROM "MerchantStaff" s
        WHERE s."merchantId" = t."merchantId"
          AND s."userId" = t."claimedByUserId"
          AND s."status" = 'active'
        LIMIT 1
    )
WHERE t."channel" = 'merchant'
  AND t."receptionStatus" = 'human_active'
  AND t."claimedByUserId" IS NOT NULL
  AND t."lastHandledByUserId" IS NULL;

-- 3) Backfill SupportTicket.assigneeStaffId:
--    - Non-closed tickets (open/waiting_requester/resolved) belong to the current active tenure
--      because legacy revokeStaff always cleared assigneeUserId on non-closed tickets.
--    - Closed tickets are anchored ONLY when there is zero prior revoked history for that
--      (merchantId, userId) AND closedAt >= activeStaff.createdAt; pre-migration re-hired
--      staff NEVER regain prior-tenure closed ticket access (assigneeUserId kept for audit).
UPDATE "SupportTicket" t
SET "assigneeStaffId" = s."id"
FROM "MerchantStaff" s
WHERE t."channel" = 'merchant'
  AND t."assigneeUserId" IS NOT NULL
  AND t."assigneeStaffId" IS NULL
  AND s."merchantId" = t."merchantId"
  AND s."userId" = t."assigneeUserId"
  AND s."status" = 'active'
  AND (
      t."status" <> 'closed'
      OR (
          t."closedAt" IS NOT NULL
          AND t."closedAt" >= s."createdAt"
          AND NOT EXISTS (
              SELECT 1
              FROM "MerchantStaff" prev
              WHERE prev."merchantId" = t."merchantId"
                AND prev."userId" = t."assigneeUserId"
                AND prev."status" = 'revoked'
          )
      )
  );

-- 4) Non-blocking validation (ShareUpdateExclusiveLock on referencing table, RowShareLock on referenced table)
ALTER TABLE "PreSalesConversation" VALIDATE CONSTRAINT "PreSalesConversation_claimEpoch_check";
ALTER TABLE "SupportTicket" VALIDATE CONSTRAINT "SupportTicket_claimEpoch_check";
ALTER TABLE "SupportTicket" VALIDATE CONSTRAINT "SupportTicket_assignmentEpoch_check";
ALTER TABLE "MerchantCsConfig" VALIDATE CONSTRAINT "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey";
ALTER TABLE "PreSalesConversation" VALIDATE CONSTRAINT "PreSalesConversation_lastHandledByUserId_fkey";
ALTER TABLE "PreSalesConversation" VALIDATE CONSTRAINT "PreSalesConversation_lastHandledStaffId_fkey";
ALTER TABLE "SupportTicket" VALIDATE CONSTRAINT "SupportTicket_lastHandledByUserId_fkey";
ALTER TABLE "SupportTicket" VALIDATE CONSTRAINT "SupportTicket_lastHandledStaffId_fkey";
ALTER TABLE "SupportTicket" VALIDATE CONSTRAINT "SupportTicket_assigneeStaffId_fkey";
