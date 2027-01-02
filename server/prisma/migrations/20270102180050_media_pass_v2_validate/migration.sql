-- Media Pass V2 (Stage 2 — Backfill existing rows & validate NOT VALID constraints).
-- Runs in its own committed migration after Stage 1 so VALIDATE CONSTRAINT acquires only
-- SHARE UPDATE EXCLUSIVE (never prolonging Stage 1 ACCESS EXCLUSIVE locks).

-- Classify any in-flight V1 provisioning rows honestly so they cannot silently masquerade as `ready`.
UPDATE "MediaPass" mp
SET
    "provisioningState" = 'provisioning',
    "provisioningStartedAt" = COALESCE(mp."provisioningStartedAt", NOW())
WHERE EXISTS (
    SELECT 1 FROM "MediaEntitlementOutbox" o
    WHERE o."passId" = mp."id"
      AND o."eventType" = 'provision_and_sync'
      AND o."status" = 'pending'
);

-- Stamp `readyAt` on already-provisioned pre-V2 passes that have an active/historical grant and no pending provision.
UPDATE "MediaPass"
SET "readyAt" = "updatedAt"
WHERE "provisioningState" = 'ready'
  AND "readyAt" IS NULL
  AND ("expiresAt" IS NOT NULL OR "lastGrantSequence" > 0);

ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_provisioningState_chk";
ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_appliedVersion_nonneg_chk";
ALTER TABLE "MediaEntitlementOutbox" VALIDATE CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
