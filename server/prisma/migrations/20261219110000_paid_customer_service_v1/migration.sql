-- add-paid-customer-service-v1 (Migration A):
-- Schema tables, columns, foreign keys, conservation & domain CHECK constraints,
-- and rolling-deploy BEFORE INSERT trigger for SupportTicketMessage.senderType.
-- All indexes on existing tables and all partial unique indexes live in dedicated
-- single-statement CREATE [UNIQUE] INDEX CONCURRENTLY migrations.

-- 1. Extend existing tables
ALTER TABLE "AiGeneration" ADD COLUMN "merchantId" INTEGER;

ALTER TABLE "AiRuntimeConfig"
  ADD COLUMN "customerServiceAiEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "customerServiceAiReasoningMode" TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN "customerServiceAiAudience" TEXT NOT NULL DEFAULT 'pilot';

ALTER TABLE "AiRuntimeConfig" DROP CONSTRAINT "AiRuntimeConfig_flags";
ALTER TABLE "AiRuntimeConfig"
  ADD CONSTRAINT "AiRuntimeConfig_flags" CHECK (
    (NOT "productCopilotEnabled" OR "enabled")
    AND (NOT "merchantAgentEnabled" OR "enabled")
    AND (NOT "customerServiceAiEnabled" OR "enabled")
  ),
  ADD CONSTRAINT "AiRuntimeConfig_customerServiceAiReasoningMode_check" CHECK ("customerServiceAiReasoningMode" IN ('none', 'default')),
  ADD CONSTRAINT "AiRuntimeConfig_customerServiceAiAudience_check" CHECK ("customerServiceAiAudience" IN ('pilot', 'all'));

ALTER TABLE "AiGeneration" DROP CONSTRAINT "AiGeneration_feature_check";
ALTER TABLE "AiGeneration" DROP CONSTRAINT "AiGeneration_targetType_check";
ALTER TABLE "AiGeneration" DROP CONSTRAINT "AiGeneration_actorRole_check";
ALTER TABLE "AiGeneration"
  ADD CONSTRAINT "AiGeneration_feature_check" CHECK (
    "feature" IN (
      'product_content_copilot',
      'merchant_operations_agent',
      'customer_service_draft',
      'customer_service_preview',
      'customer_service_reply'
    )
  ),
  ADD CONSTRAINT "AiGeneration_targetType_check" CHECK (
    "targetType" IN (
      'product',
      'product_draft',
      'merchant_agent',
      'cs_config',
      'cs_pre_sales',
      'cs_after_sales'
    )
  ),
  ADD CONSTRAINT "AiGeneration_actorRole_check" CHECK ("actorRole" IN ('merchant', 'admin', 'system'));

ALTER TABLE "Merchant"
  ADD COLUMN "customerServiceAiPilot" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "SupportTicket"
  ADD COLUMN "receptionStatus" TEXT NOT NULL DEFAULT 'unclaimed',
  ADD COLUMN "claimedByUserId" INTEGER,
  ADD COLUMN "claimedAt" TIMESTAMPTZ(3),
  ADD COLUMN "claimExpiresAt" TIMESTAMPTZ(3),
  ADD COLUMN "latestBuyerMessageId" INTEGER,
  ADD COLUMN "buyerMessageEpoch" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clarifyCountTotal" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clarifyConsecutive" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "SupportTicket"
  ADD CONSTRAINT "SupportTicket_receptionStatus_check" CHECK (
    "receptionStatus" IN ('unclaimed', 'ai_replied', 'waiting_human', 'human_active')
    AND ("receptionStatus" = 'human_active') = ("claimedByUserId" IS NOT NULL)
    AND ("receptionStatus" = 'human_active' OR "claimExpiresAt" IS NULL)
    AND "buyerMessageEpoch" >= 0
    AND "clarifyCountTotal" >= 0
    AND "clarifyConsecutive" >= 0
  );

ALTER TABLE "SupportTicketMessage"
  ADD COLUMN "senderType" TEXT NOT NULL DEFAULT 'human',
  ADD COLUMN "aiDisclosureVersion" TEXT,
  ADD COLUMN "aiTaskId" INTEGER,
  ADD COLUMN "knowledgeVersionId" INTEGER,
  ADD COLUMN "citedKnowledgeItemIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "aiGenerationId" INTEGER;

-- Rolling-deploy & rollback compatibility trigger:
-- Pre-M1 app/worker instances omit `senderType` on system events, so PostgreSQL
-- applies the column DEFAULT ('human'). Keep this trigger active across M1
-- deployment & rollback windows; drop it only in a subsequent post-rollout release.
CREATE OR REPLACE FUNCTION support_ticket_message_sync_sender_type()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."kind" = 'event' AND NEW."authorRole" = 'system' AND NEW."senderType" = 'human' THEN
    NEW."senderType" := 'system';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SupportTicketMessage_sync_sender_type_trg"
BEFORE INSERT ON "SupportTicketMessage"
FOR EACH ROW
EXECUTE FUNCTION support_ticket_message_sync_sender_type();

-- 2. Create billing, config, pre-sales, read-cursor, task and circuit tables
CREATE TABLE "CustomerServicePlan" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "includedReplies" INTEGER NOT NULL,
    "pricePoints" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" INTEGER NOT NULL,
    "updatedByUserId" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerServicePlan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServicePlan_planType_check" CHECK ("planType" IN ('trial', 'paid')),
    CONSTRAINT "CustomerServicePlan_status_check" CHECK ("status" IN ('active', 'inactive')),
    CONSTRAINT "CustomerServicePlan_commercial_check" CHECK (
      "durationDays" > 0
      AND "includedReplies" > 0
      AND "version" >= 1
      AND (
        ("planType" = 'trial' AND "pricePoints" = 0)
        OR ("planType" = 'paid' AND "pricePoints" > 0)
      )
    )
);

CREATE TABLE "CustomerServicePeriodGroup" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "serviceEndedAt" TIMESTAMPTZ(3),
    "graceCloseAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerServicePeriodGroup_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServicePeriodGroup_status_check" CHECK ("status" IN ('active', 'grace', 'closed')),
    CONSTRAINT "CustomerServicePeriodGroup_grace_anchor_check" CHECK (
      ("status" = 'active' AND "serviceEndedAt" IS NULL AND "graceCloseAt" IS NULL)
      OR ("status" IN ('grace', 'closed') AND "serviceEndedAt" IS NOT NULL AND "graceCloseAt" IS NOT NULL AND "graceCloseAt" > "serviceEndedAt")
    )
);

CREATE TABLE "CustomerServicePurchaseOrder" (
    "id" SERIAL NOT NULL,
    "orderNo" TEXT NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "buyerUserId" INTEGER NOT NULL,
    "planId" INTEGER NOT NULL,
    "planCodeSnapshot" TEXT NOT NULL,
    "planTypeSnapshot" TEXT NOT NULL,
    "planVersionSnapshot" INTEGER NOT NULL,
    "durationDaysSnapshot" INTEGER NOT NULL,
    "includedRepliesSnapshot" INTEGER NOT NULL,
    "pricePointsSnapshot" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'completed',
    "idempotencyKey" TEXT NOT NULL,
    "requestPayloadHash" CHAR(64) NOT NULL,
    "chargePointLogId" INTEGER,
    "chargedPoints" INTEGER NOT NULL,
    "refundedPoints" INTEGER NOT NULL DEFAULT 0,
    "refundPointLogId" INTEGER,
    "adjustmentDecidedAt" TIMESTAMPTZ(3),
    "adjustmentByUserId" INTEGER,
    "adjustmentReasonCategory" TEXT,
    "adjustmentReason" TEXT,
    "adjustmentOutageEventId" TEXT,
    "adjustmentRevokedEntitlement" BOOLEAN,
    "adjustmentIdempotencyKey" TEXT,
    "adjustmentPayloadHash" CHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerServicePurchaseOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServicePurchaseOrder_planType_check" CHECK ("planTypeSnapshot" IN ('trial', 'paid')),
    CONSTRAINT "CustomerServicePurchaseOrder_status_check" CHECK ("status" IN ('completed', 'refunded_partial', 'refunded_full')),
    CONSTRAINT "CustomerServicePurchaseOrder_money_check" CHECK (
      "durationDaysSnapshot" > 0
      AND "includedRepliesSnapshot" > 0
      AND "planVersionSnapshot" >= 1
      AND "pricePointsSnapshot" >= 0
      AND "chargedPoints" >= 0
      AND "refundedPoints" >= 0
      AND "refundedPoints" <= "chargedPoints"
      AND (
        ("planTypeSnapshot" = 'trial' AND "pricePointsSnapshot" = 0 AND "chargedPoints" = 0)
        OR ("planTypeSnapshot" = 'paid' AND "pricePointsSnapshot" > 0 AND "chargedPoints" = "pricePointsSnapshot")
      )
      AND ("chargePointLogId" IS NOT NULL) = ("chargedPoints" > 0)
      AND ("refundPointLogId" IS NOT NULL) = ("refundedPoints" > 0)
    ),
    CONSTRAINT "CustomerServicePurchaseOrder_adjustment_check" CHECK (
      ("adjustmentReasonCategory" IS NULL OR "adjustmentReasonCategory" IN ('outage_refund', 'merchant_cancel', 'billing_error', 'goodwill_partial', 'no_refund'))
      AND (("adjustmentReasonCategory" IS NOT DISTINCT FROM 'outage_refund') = ("adjustmentOutageEventId" IS NOT NULL))
      AND (NOT ("refundedPoints" = "chargedPoints" AND "chargedPoints" > 0) OR "adjustmentRevokedEntitlement" IS TRUE)
    )
);

CREATE TABLE "CustomerServiceEntitlement" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "periodGroupId" INTEGER NOT NULL,
    "purchaseOrderId" INTEGER NOT NULL,
    "planType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "originalEndsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "endedAt" TIMESTAMPTZ(3),
    "endReason" TEXT,
    "includedReplies" INTEGER NOT NULL,
    "bonusReplies" INTEGER NOT NULL DEFAULT 0,
    "usedReplies" INTEGER NOT NULL DEFAULT 0,
    "revokedReplies" INTEGER NOT NULL DEFAULT 0,
    "forfeitedReplies" INTEGER NOT NULL DEFAULT 0,
    "remainingReplies" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerServiceEntitlement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServiceEntitlement_planType_check" CHECK ("planType" IN ('trial', 'paid')),
    CONSTRAINT "CustomerServiceEntitlement_status_check" CHECK ("status" IN ('scheduled', 'active', 'expired', 'superseded_by_paid', 'revoked')),
    CONSTRAINT "CustomerServiceEntitlement_endReason_check" CHECK (
      "endReason" IS NULL OR "endReason" IN ('expired_natural', 'trial_quota_exhausted', 'superseded_by_paid', 'admin_revoked')
    ),
    CONSTRAINT "CustomerServiceEntitlement_time_check" CHECK ("endsAt" >= "originalEndsAt" AND "originalEndsAt" > "startsAt"),
    CONSTRAINT "CustomerServiceEntitlement_conservation_check" CHECK (
      "includedReplies" > 0
      AND "bonusReplies" >= 0
      AND "usedReplies" >= 0
      AND "revokedReplies" >= 0
      AND "forfeitedReplies" >= 0
      AND "remainingReplies" >= 0
      AND "remainingReplies" = "includedReplies" + "bonusReplies" - "usedReplies" - "revokedReplies" - "forfeitedReplies"
    )
);

CREATE TABLE "CustomerServiceQuotaLedger" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "entitlementId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "remainingAfter" INTEGER NOT NULL,
    "aiTaskId" INTEGER,
    "compensationId" INTEGER,
    "channel" TEXT,
    "conversationRef" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerServiceQuotaLedger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServiceQuotaLedger_kind_check" CHECK ("kind" IN ('grant', 'ai_reply_consume', 'outage_grant', 'refund_revoke', 'expire_forfeit')),
    CONSTRAINT "CustomerServiceQuotaLedger_channel_check" CHECK ("channel" IS NULL OR "channel" IN ('pre_sales', 'after_sales')),
    CONSTRAINT "CustomerServiceQuotaLedger_delta_check" CHECK ("delta" <> 0 AND "remainingAfter" >= 0)
);

CREATE TABLE "CustomerServiceOutageCompensation" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "purchaseOrderId" INTEGER NOT NULL,
    "entitlementId" INTEGER NOT NULL,
    "outageEventId" TEXT NOT NULL,
    "bonusDays" INTEGER NOT NULL DEFAULT 0,
    "bonusReplies" INTEGER NOT NULL DEFAULT 0,
    "previousEndsAt" TIMESTAMPTZ(3) NOT NULL,
    "newEndsAt" TIMESTAMPTZ(3) NOT NULL,
    "scheduledPreviousStartsAt" TIMESTAMPTZ(3),
    "scheduledNewStartsAt" TIMESTAMPTZ(3),
    "reason" TEXT NOT NULL,
    "adminUserId" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestPayloadHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerServiceOutageCompensation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServiceOutageCompensation_bonus_check" CHECK (
      "bonusDays" >= 0 AND "bonusReplies" >= 0 AND ("bonusDays" > 0 OR "bonusReplies" > 0)
    )
);

CREATE TABLE "MerchantCsConfig" (
    "merchantId" INTEGER NOT NULL,
    "preSalesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "preSalesAiEnabled" BOOLEAN NOT NULL DEFAULT false,
    "afterSalesAiEnabled" BOOLEAN NOT NULL DEFAULT false,
    "aiPaused" BOOLEAN NOT NULL DEFAULT false,
    "aiGraceDelaySec" INTEGER NOT NULL DEFAULT 20,
    "activeKnowledgeVersionId" INTEGER,
    "authEpoch" INTEGER NOT NULL DEFAULT 1,
    "draftServiceOverview" TEXT NOT NULL DEFAULT '',
    "serviceHoursText" TEXT,
    "draftPolicyBoundary" TEXT NOT NULL DEFAULT '',
    "draftHandoffRule" TEXT NOT NULL DEFAULT '',
    "draftFaqItems" JSONB NOT NULL DEFAULT '[]',
    "draftHash" CHAR(64),
    "draftUpdatedAt" TIMESTAMPTZ(3),
    "updatedByUserId" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MerchantCsConfig_pkey" PRIMARY KEY ("merchantId"),
    CONSTRAINT "MerchantCsConfig_epoch_delay_check" CHECK ("authEpoch" >= 1 AND "aiGraceDelaySec" >= 0 AND "aiGraceDelaySec" <= 300)
);

CREATE TABLE "MerchantCsPreviewPass" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "draftHash" CHAR(64) NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "validatorVersion" TEXT NOT NULL,
    "previewSuiteVersion" TEXT NOT NULL,
    "caseResults" JSONB NOT NULL,
    "allPassed" BOOLEAN NOT NULL DEFAULT false,
    "confirmedByUserId" INTEGER,
    "confirmedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MerchantCsPreviewPass_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MerchantCsKnowledgeVersion" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "snapshotHash" CHAR(64) NOT NULL,
    "serviceOverviewSnapshot" TEXT NOT NULL,
    "serviceHoursTextSnapshot" TEXT,
    "policyBoundarySnapshot" TEXT NOT NULL,
    "handoffRuleSnapshot" TEXT NOT NULL,
    "faqItemsSnapshot" JSONB NOT NULL,
    "publishedByUserId" INTEGER NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "previewPassId" INTEGER NOT NULL,
    "legalConsentVersion" TEXT NOT NULL,

    CONSTRAINT "MerchantCsKnowledgeVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MerchantCsKnowledgeVersion_versionNo_check" CHECK ("versionNo" >= 1)
);

CREATE TABLE "PreSalesConversation" (
    "id" SERIAL NOT NULL,
    "conversationNo" TEXT NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "buyerUserId" INTEGER NOT NULL,
    "servicePeriodGroupId" INTEGER NOT NULL,
    "sourceType" TEXT NOT NULL,
    "initialProductId" INTEGER,
    "sourceProductId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'open',
    "closeReason" TEXT,
    "closedAt" TIMESTAMPTZ(3),
    "graceCloseAt" TIMESTAMPTZ(3),
    "receptionStatus" TEXT NOT NULL DEFAULT 'unclaimed',
    "claimedByUserId" INTEGER,
    "claimedAt" TIMESTAMPTZ(3),
    "claimExpiresAt" TIMESTAMPTZ(3),
    "latestBuyerMessageId" INTEGER,
    "buyerMessageEpoch" INTEGER NOT NULL DEFAULT 0,
    "clarifyCountTotal" INTEGER NOT NULL DEFAULT 0,
    "clarifyConsecutive" INTEGER NOT NULL DEFAULT 0,
    "lastActivityAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestKey" TEXT NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PreSalesConversation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PreSalesConversation_sourceType_check" CHECK (
      ("sourceType" = 'shop' AND "initialProductId" IS NULL)
      OR ("sourceType" = 'product' AND "initialProductId" IS NOT NULL AND "sourceProductId" IS NOT NULL)
    ),
    CONSTRAINT "PreSalesConversation_status_check" CHECK ("status" IN ('open', 'grace', 'closed')),
    CONSTRAINT "PreSalesConversation_receptionStatus_check" CHECK (
      "receptionStatus" IN ('unclaimed', 'ai_replied', 'waiting_human', 'human_active')
      AND ("receptionStatus" = 'human_active') = ("claimedByUserId" IS NOT NULL)
      AND ("receptionStatus" = 'human_active' OR "claimExpiresAt" IS NULL)
      AND "buyerMessageEpoch" >= 0
      AND "clarifyCountTotal" >= 0
      AND "clarifyConsecutive" >= 0
    )
);

CREATE TABLE "PreSalesMessage" (
    "id" SERIAL NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "authorUserId" INTEGER,
    "authorRole" TEXT NOT NULL,
    "senderType" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "eventCode" TEXT,
    "contextProductIdSnapshot" INTEGER,
    "aiDisclosureVersion" TEXT,
    "aiTaskId" INTEGER,
    "knowledgeVersionId" INTEGER,
    "citedKnowledgeItemIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "aiGenerationId" INTEGER,
    "requestKey" TEXT,
    "requestHash" CHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PreSalesMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PreSalesMessage_kind_sender_author_check" CHECK (
      ("kind" = 'event' AND "senderType" = 'system' AND "authorRole" = 'system' AND "authorUserId" IS NULL AND "aiTaskId" IS NULL)
      OR ("kind" = 'message' AND "senderType" = 'human' AND "authorRole" IN ('buyer', 'merchant') AND "authorUserId" IS NOT NULL AND "aiTaskId" IS NULL)
      OR ("kind" = 'product_card' AND "senderType" = 'human' AND "authorRole" = 'buyer' AND "authorUserId" IS NOT NULL AND "aiTaskId" IS NULL AND "contextProductIdSnapshot" IS NOT NULL)
      OR ("kind" = 'message' AND "senderType" = 'ai' AND "authorRole" = 'merchant' AND "authorUserId" IS NULL AND "aiTaskId" IS NOT NULL)
    )
);

CREATE TABLE "PreSalesContextSwitchReceipt" (
    "id" SERIAL NOT NULL,
    "buyerUserId" INTEGER NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "outcome" TEXT NOT NULL,
    "messageId" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PreSalesContextSwitchReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PreSalesContextSwitchReceipt_outcome_message_check" CHECK (
      ("outcome" = 'switched' AND "messageId" IS NOT NULL)
      OR ("outcome" = 'unchanged' AND "messageId" IS NULL)
    )
);

CREATE TABLE "ConversationReadState" (
    "id" SERIAL NOT NULL,
    "principalUserId" INTEGER NOT NULL,
    "participantRole" TEXT NOT NULL,
    "conversationType" TEXT NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "lastReadMessageId" INTEGER NOT NULL DEFAULT 0,
    "lastReadAt" TIMESTAMPTZ(3) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ConversationReadState_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ConversationReadState_domain_check" CHECK (
      "participantRole" IN ('buyer', 'merchant', 'admin')
      AND "conversationType" IN ('pre_sales', 'support')
      AND "lastReadMessageId" >= 0
    )
);

CREATE TABLE "CustomerServiceAiTask" (
    "id" SERIAL NOT NULL,
    "channel" TEXT NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "triggerMessageId" INTEGER NOT NULL,
    "buyerMessageEpoch" INTEGER NOT NULL,
    "entitlementId" INTEGER NOT NULL,
    "knowledgeVersionIdSnapshot" INTEGER NOT NULL,
    "configAuthEpochSnapshot" INTEGER NOT NULL,
    "runtimeConfigVersionSnapshot" INTEGER NOT NULL,
    "sourceProductIdSnapshot" INTEGER,
    "orderId" INTEGER,
    "orderStateDigest" CHAR(64),
    "orderLatestEventIdSnapshot" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "scheduledRunAt" TIMESTAMPTZ(3) NOT NULL,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 2,
    "lastOutcomeCode" TEXT,
    "aiGenerationId" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CustomerServiceAiTask_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerServiceAiTask_channel_status_check" CHECK (
      "channel" IN ('pre_sales', 'after_sales')
      AND "status" IN ('pending', 'leased', 'published', 'handoff', 'superseded', 'discarded_stale', 'failed_terminal')
      AND "attemptCount" >= 0
      AND "maxAttempts" >= 1
    )
);

CREATE TABLE "CustomerServiceAiCircuitState" (
    "scope" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'closed',
    "windowStartedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "windowTotal" INTEGER NOT NULL DEFAULT 0,
    "windowFailures" INTEGER NOT NULL DEFAULT 0,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "openedUntil" TIMESTAMPTZ(3),
    "lastErrorCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerServiceAiCircuitState_pkey" PRIMARY KEY ("scope"),
    CONSTRAINT "CustomerServiceAiCircuitState_state_check" CHECK (
      "state" IN ('closed', 'open', 'half_open')
      AND "windowTotal" >= 0
      AND "windowFailures" >= 0
      AND "consecutiveFailures" >= 0
    )
);

-- 3. Indexes on newly created tables only (existing-table indexes & partial unique indexes live in separate CONCURRENTLY migrations)
CREATE UNIQUE INDEX "CustomerServicePlan_code_key" ON "CustomerServicePlan"("code");
CREATE INDEX "CustomerServicePlan_status_planType_sortOrder_idx" ON "CustomerServicePlan"("status", "planType", "sortOrder");

CREATE INDEX "CustomerServicePeriodGroup_merchantId_status_idx" ON "CustomerServicePeriodGroup"("merchantId", "status");
CREATE INDEX "CustomerServicePeriodGroup_status_graceCloseAt_idx" ON "CustomerServicePeriodGroup"("status", "graceCloseAt");

CREATE UNIQUE INDEX "CustomerServicePurchaseOrder_orderNo_key" ON "CustomerServicePurchaseOrder"("orderNo");
CREATE UNIQUE INDEX "CustomerServicePurchaseOrder_chargePointLogId_key" ON "CustomerServicePurchaseOrder"("chargePointLogId");
CREATE UNIQUE INDEX "CustomerServicePurchaseOrder_refundPointLogId_key" ON "CustomerServicePurchaseOrder"("refundPointLogId");
CREATE INDEX "CustomerServicePurchaseOrder_merchantId_createdAt_idx" ON "CustomerServicePurchaseOrder"("merchantId", "createdAt");
CREATE INDEX "CustomerServicePurchaseOrder_status_createdAt_idx" ON "CustomerServicePurchaseOrder"("status", "createdAt");
CREATE UNIQUE INDEX "CustomerServicePurchaseOrder_merchantId_idempotencyKey_key" ON "CustomerServicePurchaseOrder"("merchantId", "idempotencyKey");

CREATE UNIQUE INDEX "CustomerServiceEntitlement_purchaseOrderId_key" ON "CustomerServiceEntitlement"("purchaseOrderId");
CREATE INDEX "CustomerServiceEntitlement_merchantId_status_idx" ON "CustomerServiceEntitlement"("merchantId", "status");
CREATE INDEX "CustomerServiceEntitlement_status_endsAt_idx" ON "CustomerServiceEntitlement"("status", "endsAt");
CREATE INDEX "CustomerServiceEntitlement_periodGroupId_status_idx" ON "CustomerServiceEntitlement"("periodGroupId", "status");

CREATE UNIQUE INDEX "CustomerServiceQuotaLedger_aiTaskId_key" ON "CustomerServiceQuotaLedger"("aiTaskId");
CREATE UNIQUE INDEX "CustomerServiceQuotaLedger_compensationId_key" ON "CustomerServiceQuotaLedger"("compensationId");
CREATE INDEX "CustomerServiceQuotaLedger_merchantId_createdAt_id_idx" ON "CustomerServiceQuotaLedger"("merchantId", "createdAt", "id");
CREATE INDEX "CustomerServiceQuotaLedger_entitlementId_createdAt_id_idx" ON "CustomerServiceQuotaLedger"("entitlementId", "createdAt", "id");

CREATE INDEX "CustomerServiceOutageCompensation_merchantId_createdAt_idx" ON "CustomerServiceOutageCompensation"("merchantId", "createdAt");
CREATE UNIQUE INDEX "CustomerServiceOutageCompensation_purchaseOrderId_idempoten_key" ON "CustomerServiceOutageCompensation"("purchaseOrderId", "idempotencyKey");
CREATE UNIQUE INDEX "CustomerServiceOutageCompensation_purchaseOrderId_outageEve_key" ON "CustomerServiceOutageCompensation"("purchaseOrderId", "outageEventId");

CREATE UNIQUE INDEX "MerchantCsConfig_activeKnowledgeVersionId_key" ON "MerchantCsConfig"("activeKnowledgeVersionId");
CREATE INDEX "MerchantCsPreviewPass_merchantId_draftHash_createdAt_idx" ON "MerchantCsPreviewPass"("merchantId", "draftHash", "createdAt");
CREATE INDEX "MerchantCsKnowledgeVersion_merchantId_publishedAt_idx" ON "MerchantCsKnowledgeVersion"("merchantId", "publishedAt");
CREATE UNIQUE INDEX "MerchantCsKnowledgeVersion_merchantId_versionNo_key" ON "MerchantCsKnowledgeVersion"("merchantId", "versionNo");

CREATE UNIQUE INDEX "PreSalesConversation_conversationNo_key" ON "PreSalesConversation"("conversationNo");
CREATE INDEX "PreSalesConversation_merchantId_status_lastActivityAt_idx" ON "PreSalesConversation"("merchantId", "status", "lastActivityAt");
CREATE INDEX "PreSalesConversation_buyerUserId_status_lastActivityAt_idx" ON "PreSalesConversation"("buyerUserId", "status", "lastActivityAt");
CREATE INDEX "PreSalesConversation_servicePeriodGroupId_status_idx" ON "PreSalesConversation"("servicePeriodGroupId", "status");
CREATE INDEX "PreSalesConversation_receptionStatus_claimExpiresAt_idx" ON "PreSalesConversation"("receptionStatus", "claimExpiresAt");
CREATE UNIQUE INDEX "PreSalesConversation_buyerUserId_requestKey_key" ON "PreSalesConversation"("buyerUserId", "requestKey");

CREATE UNIQUE INDEX "PreSalesMessage_aiTaskId_key" ON "PreSalesMessage"("aiTaskId");
CREATE INDEX "PreSalesMessage_conversationId_id_idx" ON "PreSalesMessage"("conversationId", "id");

CREATE UNIQUE INDEX "PreSalesContextSwitchReceipt_messageId_key" ON "PreSalesContextSwitchReceipt"("messageId");
CREATE INDEX "PreSalesContextSwitchReceipt_conversationId_createdAt_idx" ON "PreSalesContextSwitchReceipt"("conversationId", "createdAt");
CREATE UNIQUE INDEX "PreSalesContextSwitchReceipt_buyerUserId_requestKey_key" ON "PreSalesContextSwitchReceipt"("buyerUserId", "requestKey");

CREATE INDEX "ConversationReadState_principalUserId_participantRole_conve_idx" ON "ConversationReadState"("principalUserId", "participantRole", "conversationType");
CREATE INDEX "ConversationReadState_conversationType_conversationId_idx" ON "ConversationReadState"("conversationType", "conversationId");
CREATE UNIQUE INDEX "ConversationReadState_principalUserId_participantRole_conve_key" ON "ConversationReadState"("principalUserId", "participantRole", "conversationType", "conversationId");

CREATE INDEX "CustomerServiceAiTask_status_scheduledRunAt_idx" ON "CustomerServiceAiTask"("status", "scheduledRunAt");
CREATE INDEX "CustomerServiceAiTask_status_leaseUntil_attemptCount_idx" ON "CustomerServiceAiTask"("status", "leaseUntil", "attemptCount");
CREATE INDEX "CustomerServiceAiTask_merchantId_status_idx" ON "CustomerServiceAiTask"("merchantId", "status");
CREATE UNIQUE INDEX "CustomerServiceAiTask_channel_conversationId_triggerMessage_key" ON "CustomerServiceAiTask"("channel", "conversationId", "triggerMessageId");

-- 4. Foreign keys
ALTER TABLE "AiGeneration" ADD CONSTRAINT "AiGeneration_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupportTicketMessage" ADD CONSTRAINT "SupportTicketMessage_aiTaskId_fkey" FOREIGN KEY ("aiTaskId") REFERENCES "CustomerServiceAiTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupportTicketMessage" ADD CONSTRAINT "SupportTicketMessage_knowledgeVersionId_fkey" FOREIGN KEY ("knowledgeVersionId") REFERENCES "MerchantCsKnowledgeVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServicePlan" ADD CONSTRAINT "CustomerServicePlan_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePlan" ADD CONSTRAINT "CustomerServicePlan_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServicePeriodGroup" ADD CONSTRAINT "CustomerServicePeriodGroup_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_planId_fkey" FOREIGN KEY ("planId") REFERENCES "CustomerServicePlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_chargePointLogId_fkey" FOREIGN KEY ("chargePointLogId") REFERENCES "PointLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_refundPointLogId_fkey" FOREIGN KEY ("refundPointLogId") REFERENCES "PointLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServicePurchaseOrder" ADD CONSTRAINT "CustomerServicePurchaseOrder_adjustmentByUserId_fkey" FOREIGN KEY ("adjustmentByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServiceEntitlement" ADD CONSTRAINT "CustomerServiceEntitlement_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceEntitlement" ADD CONSTRAINT "CustomerServiceEntitlement_periodGroupId_fkey" FOREIGN KEY ("periodGroupId") REFERENCES "CustomerServicePeriodGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceEntitlement" ADD CONSTRAINT "CustomerServiceEntitlement_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "CustomerServicePurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServiceQuotaLedger" ADD CONSTRAINT "CustomerServiceQuotaLedger_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceQuotaLedger" ADD CONSTRAINT "CustomerServiceQuotaLedger_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "CustomerServiceEntitlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceQuotaLedger" ADD CONSTRAINT "CustomerServiceQuotaLedger_aiTaskId_fkey" FOREIGN KEY ("aiTaskId") REFERENCES "CustomerServiceAiTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceQuotaLedger" ADD CONSTRAINT "CustomerServiceQuotaLedger_compensationId_fkey" FOREIGN KEY ("compensationId") REFERENCES "CustomerServiceOutageCompensation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServiceOutageCompensation" ADD CONSTRAINT "CustomerServiceOutageCompensation_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceOutageCompensation" ADD CONSTRAINT "CustomerServiceOutageCompensation_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "CustomerServicePurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceOutageCompensation" ADD CONSTRAINT "CustomerServiceOutageCompensation_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "CustomerServiceEntitlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceOutageCompensation" ADD CONSTRAINT "CustomerServiceOutageCompensation_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MerchantCsConfig" ADD CONSTRAINT "MerchantCsConfig_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MerchantCsConfig" ADD CONSTRAINT "MerchantCsConfig_activeKnowledgeVersionId_fkey" FOREIGN KEY ("activeKnowledgeVersionId") REFERENCES "MerchantCsKnowledgeVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MerchantCsConfig" ADD CONSTRAINT "MerchantCsConfig_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MerchantCsPreviewPass" ADD CONSTRAINT "MerchantCsPreviewPass_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MerchantCsPreviewPass" ADD CONSTRAINT "MerchantCsPreviewPass_confirmedByUserId_fkey" FOREIGN KEY ("confirmedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MerchantCsKnowledgeVersion" ADD CONSTRAINT "MerchantCsKnowledgeVersion_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MerchantCsKnowledgeVersion" ADD CONSTRAINT "MerchantCsKnowledgeVersion_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MerchantCsKnowledgeVersion" ADD CONSTRAINT "MerchantCsKnowledgeVersion_previewPassId_fkey" FOREIGN KEY ("previewPassId") REFERENCES "MerchantCsPreviewPass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_servicePeriodGroupId_fkey" FOREIGN KEY ("servicePeriodGroupId") REFERENCES "CustomerServicePeriodGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_initialProductId_fkey" FOREIGN KEY ("initialProductId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_sourceProductId_fkey" FOREIGN KEY ("sourceProductId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesConversation" ADD CONSTRAINT "PreSalesConversation_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PreSalesMessage" ADD CONSTRAINT "PreSalesMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "PreSalesConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesMessage" ADD CONSTRAINT "PreSalesMessage_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesMessage" ADD CONSTRAINT "PreSalesMessage_contextProductIdSnapshot_fkey" FOREIGN KEY ("contextProductIdSnapshot") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesMessage" ADD CONSTRAINT "PreSalesMessage_aiTaskId_fkey" FOREIGN KEY ("aiTaskId") REFERENCES "CustomerServiceAiTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesMessage" ADD CONSTRAINT "PreSalesMessage_knowledgeVersionId_fkey" FOREIGN KEY ("knowledgeVersionId") REFERENCES "MerchantCsKnowledgeVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PreSalesContextSwitchReceipt" ADD CONSTRAINT "PreSalesContextSwitchReceipt_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesContextSwitchReceipt" ADD CONSTRAINT "PreSalesContextSwitchReceipt_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "PreSalesConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PreSalesContextSwitchReceipt" ADD CONSTRAINT "PreSalesContextSwitchReceipt_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "PreSalesMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ConversationReadState" ADD CONSTRAINT "ConversationReadState_principalUserId_fkey" FOREIGN KEY ("principalUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "CustomerServiceEntitlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_knowledgeVersionIdSnapshot_fkey" FOREIGN KEY ("knowledgeVersionIdSnapshot") REFERENCES "MerchantCsKnowledgeVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerServiceAiTask" ADD CONSTRAINT "CustomerServiceAiTask_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
