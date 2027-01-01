-- MoNexus × Emby × PikPak Media Pass Entitlement Ledger (Phase 1)
-- Safe additive migration: creates only new tables and indexes on new tables.

CREATE TABLE "MediaPass" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "serviceNamespace" TEXT NOT NULL DEFAULT 'monexus-prod',
    "expiresAt" TIMESTAMPTZ(3),
    "graceUntil" TIMESTAMPTZ(3),
    "manualGraceUntil" TIMESTAMPTZ(3),
    "nextQuotaExpiryAt" TIMESTAMPTZ(3),
    "baseQuotaBytes" BIGINT NOT NULL DEFAULT 536870912000,
    "effectiveQuotaBytes" BIGINT NOT NULL DEFAULT 536870912000,
    "lifecycleState" TEXT NOT NULL DEFAULT 'inactive',
    "policyVersion" INTEGER NOT NULL DEFAULT 0,
    "lastGrantSequence" INTEGER NOT NULL DEFAULT 0,
    "purgeGeneration" INTEGER NOT NULL DEFAULT 0,
    "lastReminderExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MediaPass_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaPass_lifecycleState_chk" CHECK ("lifecycleState" IN ('inactive', 'active', 'expiring_soon', 'grace_expired', 'pending_purge', 'purging', 'purged')),
    CONSTRAINT "MediaPass_quota_nonneg_chk" CHECK ("baseQuotaBytes" >= 0 AND "effectiveQuotaBytes" >= 0),
    CONSTRAINT "MediaPass_versions_nonneg_chk" CHECK ("policyVersion" >= 0 AND "lastGrantSequence" >= 0 AND "purgeGeneration" >= 0)
);

CREATE TABLE "MediaEntitlementGrant" (
    "id" SERIAL NOT NULL,
    "passId" INTEGER NOT NULL,
    "orderId" INTEGER,
    "operationKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "policyVersionSnapshot" INTEGER NOT NULL DEFAULT 1,
    "durationDays" INTEGER NOT NULL DEFAULT 0,
    "quotaBytes" BIGINT NOT NULL DEFAULT 0,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "grantSequence" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "revokedAt" TIMESTAMPTZ(3),
    "revocationReason" TEXT,
    "source" TEXT NOT NULL DEFAULT 'order',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaEntitlementGrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaEntitlementGrant_kind_chk" CHECK ("kind" IN ('pass_days', 'quota', 'legacy_grant')),
    CONSTRAINT "MediaEntitlementGrant_status_chk" CHECK ("status" IN ('active', 'revoked')),
    CONSTRAINT "MediaEntitlementGrant_source_chk" CHECK ("source" IN ('order', 'legacy_migration', 'admin_grant')),
    CONSTRAINT "MediaEntitlementGrant_amounts_nonneg_chk" CHECK ("durationDays" >= 0 AND "quotaBytes" >= 0 AND "grantSequence" >= 1)
);

CREATE TABLE "MediaEntitlementOutbox" (
    "id" SERIAL NOT NULL,
    "eventId" TEXT NOT NULL,
    "passId" INTEGER NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMPTZ(3),

    CONSTRAINT "MediaEntitlementOutbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaEntitlementOutbox_status_chk" CHECK ("status" IN ('pending', 'delivered', 'failed')),
    CONSTRAINT "MediaEntitlementOutbox_eventType_chk" CHECK ("eventType" IN ('policy_sync', 'expiry_reminder', 'purge_pending', 'fulfillment_cancel'))
);

CREATE UNIQUE INDEX "MediaPass_userId_key" ON "MediaPass"("userId");
CREATE INDEX "MediaPass_lifecycleState_expiresAt_idx" ON "MediaPass"("lifecycleState", "expiresAt");
CREATE INDEX "MediaPass_lifecycleState_nextQuotaExpiryAt_idx" ON "MediaPass"("lifecycleState", "nextQuotaExpiryAt");
CREATE INDEX "MediaPass_graceUntil_idx" ON "MediaPass"("graceUntil");

CREATE UNIQUE INDEX "MediaEntitlementGrant_orderId_key" ON "MediaEntitlementGrant"("orderId");
CREATE UNIQUE INDEX "MediaEntitlementGrant_operationKey_key" ON "MediaEntitlementGrant"("operationKey");
CREATE UNIQUE INDEX "MediaEntitlementGrant_passId_grantSequence_key" ON "MediaEntitlementGrant"("passId", "grantSequence");
CREATE INDEX "MediaEntitlementGrant_passId_status_kind_endsAt_idx" ON "MediaEntitlementGrant"("passId", "status", "kind", "endsAt");

CREATE UNIQUE INDEX "MediaEntitlementOutbox_eventId_key" ON "MediaEntitlementOutbox"("eventId");
CREATE INDEX "MediaEntitlementOutbox_status_nextAttemptAt_id_idx" ON "MediaEntitlementOutbox"("status", "nextAttemptAt", "id");
CREATE INDEX "MediaEntitlementOutbox_passId_policyVersion_idx" ON "MediaEntitlementOutbox"("passId", "policyVersion");

ALTER TABLE "MediaPass" ADD CONSTRAINT "MediaPass_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaEntitlementGrant" ADD CONSTRAINT "MediaEntitlementGrant_passId_fkey" FOREIGN KEY ("passId") REFERENCES "MediaPass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaEntitlementGrant" ADD CONSTRAINT "MediaEntitlementGrant_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaEntitlementOutbox" ADD CONSTRAINT "MediaEntitlementOutbox_passId_fkey" FOREIGN KEY ("passId") REFERENCES "MediaPass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
