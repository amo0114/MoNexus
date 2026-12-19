-- add-paid-customer-service-v1 (Migration B):
-- Backfill historical SupportTicketMessage system events, drop the temporary rolling-deploy trigger,
-- and enforce strict senderType/kind/author consistency with NOT VALID + VALIDATE CONSTRAINT.

UPDATE "SupportTicketMessage"
SET "senderType" = 'system'
WHERE ("authorRole" = 'system' OR "kind" = 'event')
  AND "senderType" <> 'system';

DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_sender_type_trg" ON "SupportTicketMessage";
DROP FUNCTION IF EXISTS support_ticket_message_sync_sender_type();

ALTER TABLE "SupportTicketMessage"
  ADD CONSTRAINT "SupportTicketMessage_senderType_consistency_check" CHECK (
    ("kind" = 'event' AND "authorRole" = 'system' AND "senderType" = 'system' AND "authorUserId" IS NULL AND "aiTaskId" IS NULL)
    OR ("kind" = 'message' AND "authorRole" IN ('user', 'merchant', 'admin') AND "senderType" = 'human' AND "authorUserId" IS NOT NULL AND "aiTaskId" IS NULL)
    OR ("kind" = 'message' AND "authorRole" = 'merchant' AND "visibility" = 'public' AND "senderType" = 'ai' AND "authorUserId" IS NULL AND "aiTaskId" IS NOT NULL)
  ) NOT VALID;

ALTER TABLE "SupportTicketMessage"
  VALIDATE CONSTRAINT "SupportTicketMessage_senderType_consistency_check";
