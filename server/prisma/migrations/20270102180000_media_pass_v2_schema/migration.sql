-- Media Pass V2: durable event-driven gift eligibility queue, explicit provisioning readiness
-- state machine, customizable Emby username column, and proactive onboarding/alert outbox events.
-- Safe additive migration in canonical lock order (User -> MediaPass -> MediaEntitlementOutbox).

CREATE TABLE "MediaGiftEligibilityCheck" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
    "trigger" VARCHAR(32) NOT NULL,
    "sourceOrderId" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "lastError" VARCHAR(64),
    "checkedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MediaGiftEligibilityCheck_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaGiftEligibilityCheck_status_chk" CHECK ("status" IN ('pending', 'cooldown', 'granted', 'skipped_existing_pass', 'skipped_claimed')),
    CONSTRAINT "MediaGiftEligibilityCheck_trigger_chk" CHECK ("trigger" IN ('tg_bind', 'faka_delivery', 'bot_fallback')),
    CONSTRAINT "MediaGiftEligibilityCheck_nonneg_chk" CHECK ("generation" >= 1 AND "attempts" >= 0)
);

CREATE UNIQUE INDEX "MediaGiftEligibilityCheck_userId_key" ON "MediaGiftEligibilityCheck"("userId");
CREATE INDEX "MediaGiftEligibilityCheck_status_nextAttemptAt_id_idx" ON "MediaGiftEligibilityCheck"("status", "nextAttemptAt", "id");

ALTER TABLE "MediaGiftEligibilityCheck" ADD CONSTRAINT "MediaGiftEligibilityCheck_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MediaPass"
    ADD COLUMN "provisioningState" VARCHAR(32) NOT NULL DEFAULT 'ready',
    ADD COLUMN "embyUsername" VARCHAR(32),
    ADD COLUMN "readyAt" TIMESTAMPTZ(3),
    ADD COLUMN "lastAppliedPolicyVersion" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "provisioningErrorCode" VARCHAR(64),
    ADD COLUMN "provisioningStartedAt" TIMESTAMPTZ(3),
    ADD COLUMN "delayNotifiedAt" TIMESTAMPTZ(3),
    ADD COLUMN "adminAlertedAt" TIMESTAMPTZ(3);

ALTER TABLE "MediaPass" ADD CONSTRAINT "MediaPass_provisioningState_chk"
    CHECK ("provisioningState" IN ('awaiting_username', 'provisioning', 'retrying', 'ready', 'needs_manual')) NOT VALID;
ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_provisioningState_chk";

ALTER TABLE "MediaPass" ADD CONSTRAINT "MediaPass_appliedVersion_nonneg_chk"
    CHECK ("lastAppliedPolicyVersion" >= 0) NOT VALID;
ALTER TABLE "MediaPass" VALIDATE CONSTRAINT "MediaPass_appliedVersion_nonneg_chk";

ALTER TABLE "MediaEntitlementOutbox" DROP CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
ALTER TABLE "MediaEntitlementOutbox" ADD CONSTRAINT "MediaEntitlementOutbox_eventType_chk"
    CHECK ("eventType" IN (
        'policy_sync',
        'provision_and_sync',
        'welcome_pick_username',
        'provision_ready',
        'provision_delayed',
        'provision_failed',
        'expiry_reminder',
        'purge_pending',
        'fulfillment_cancel'
    )) NOT VALID;
ALTER TABLE "MediaEntitlementOutbox" VALIDATE CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
