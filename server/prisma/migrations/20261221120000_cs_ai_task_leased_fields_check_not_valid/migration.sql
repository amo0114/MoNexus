-- add-paid-customer-service-v1 (M3a / M-01a):
-- Single-statement NOT VALID CHECK so ADD CONSTRAINT takes only a brief metadata lock.
-- Pre-deployment inspection query (run before deploy; resolve any violating row to discarded_stale):
--   SELECT id, status, "leaseToken", "leaseUntil"
--   FROM "CustomerServiceAiTask"
--   WHERE "status" = 'leased' AND ("leaseToken" IS NULL OR "leaseUntil" IS NULL);
ALTER TABLE "CustomerServiceAiTask"
  ADD CONSTRAINT "CustomerServiceAiTask_leased_fields_check"
  CHECK ("status" <> 'leased' OR ("leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL))
  NOT VALID;
