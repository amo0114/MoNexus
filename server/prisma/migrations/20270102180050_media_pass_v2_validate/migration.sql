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

-- Classify any failed V1 provisioning rows (with no delivered/pending provision) as `needs_manual`.
UPDATE "MediaPass" mp
SET
    "provisioningState" = 'needs_manual',
    "provisioningStartedAt" = COALESCE(mp."provisioningStartedAt", NOW()),
    "provisioningErrorCode" = COALESCE(mp."provisioningErrorCode", 'V1_PROVISION_FAILED')
WHERE mp."provisioningState" = 'ready'
  AND EXISTS (
    SELECT 1 FROM "MediaEntitlementOutbox" o
    WHERE o."passId" = mp."id"
      AND o."eventType" = 'provision_and_sync'
      AND o."status" = 'failed'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "MediaEntitlementOutbox" o2
    WHERE o2."passId" = mp."id"
      AND o2."eventType" = 'provision_and_sync'
      AND o2."status" IN ('pending', 'delivered')
  );

-- Stamp `readyAt` and `principalPreparedAt` on already-provisioned pre-V2 passes that have
-- an active/historical grant and no pending/failed provision.
UPDATE "MediaPass"
SET
    "readyAt" = COALESCE("readyAt", "updatedAt"),
    "principalPreparedAt" = COALESCE("principalPreparedAt", "updatedAt")
WHERE "provisioningState" = 'ready'
  AND ("readyAt" IS NULL OR "principalPreparedAt" IS NULL)
  AND ("expiresAt" IS NOT NULL OR "lastGrantSequence" > 0);

ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_provisioningState_chk";
ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_appliedVersion_nonneg_chk";
ALTER TABLE "MediaEntitlementOutbox" VALIDATE CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
