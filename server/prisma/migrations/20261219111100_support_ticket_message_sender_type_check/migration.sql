-- add-paid-customer-service-v1 (Migration B):
-- Backfill historical SupportTicketMessage system events and enforce strict
-- senderType/kind/author consistency with NOT VALID + VALIDATE CONSTRAINT.
-- NOTE: Intentionally keeps `SupportTicketMessage_sync_sender_type_trg` active
-- so mixed-version rolling deploys (pre-M1 workers/app instances) and rollbacks
-- can still INSERT system events without specifying `senderType`. Dropping the
-- compatibility trigger is deferred to a post-rollout follow-up migration once
-- all nodes run M1+ and the rollback window closes.

UPDATE "SupportTicketMessage"
SET "senderType" = 'system'
WHERE ("authorRole" = 'system' OR "kind" = 'event')
  AND "senderType" <> 'system';

ALTER TABLE "SupportTicketMessage"
  ADD CONSTRAINT "SupportTicketMessage_senderType_consistency_check" CHECK (
    ("kind" = 'event' AND "authorRole" = 'system' AND "senderType" = 'system' AND "authorUserId" IS NULL AND "aiTaskId" IS NULL)
    OR ("kind" = 'message' AND "authorRole" IN ('user', 'merchant', 'admin') AND "senderType" = 'human' AND "authorUserId" IS NOT NULL AND "aiTaskId" IS NULL)
    OR ("kind" = 'message' AND "authorRole" = 'merchant' AND "visibility" = 'public' AND "senderType" = 'ai' AND "authorUserId" IS NULL AND "aiTaskId" IS NOT NULL)
  ) NOT VALID;

ALTER TABLE "SupportTicketMessage"
  VALIDATE CONSTRAINT "SupportTicketMessage_senderType_consistency_check";
