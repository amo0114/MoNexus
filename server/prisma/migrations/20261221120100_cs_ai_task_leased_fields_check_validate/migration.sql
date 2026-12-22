-- add-paid-customer-service-v1 (M3a / M-01b):
-- Single-statement VALIDATE CONSTRAINT in its own transaction (SHARE UPDATE EXCLUSIVE lock;
-- does not block concurrent reads/writes on CustomerServiceAiTask).
-- Recovery note on P3009: inspect _prisma_migrations and pg_constraint; if constraint exists
-- and convalidated=true use `prisma migrate resolve --applied`, otherwise clean invalid rows
-- and use `prisma migrate resolve --rolled-back` before re-running db:migrate:deploy.
ALTER TABLE "CustomerServiceAiTask"
  VALIDATE CONSTRAINT "CustomerServiceAiTask_leased_fields_check";
