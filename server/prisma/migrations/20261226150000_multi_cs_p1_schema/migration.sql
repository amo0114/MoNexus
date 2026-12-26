-- Multi-CS P1 Migration 1a: pure metadata DDL (new tables, columns, CHECKs, NOT VALID FKs, triggers).
-- Executed under lock_timeout via server/scripts/migrate-deploy.mjs; data backfill and FK VALIDATE live in 1b.

-- 1. MerchantCsConfig: D1 same-shop shared-read switch (defaults to false = strict mode)
ALTER TABLE "MerchantCsConfig"
    ADD COLUMN "staffSharedReadEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "staffSharedReadUpdatedAt" TIMESTAMPTZ(3),
    ADD COLUMN "staffSharedReadUpdatedByUserId" INTEGER;

ALTER TABLE "MerchantCsConfig"
    ADD CONSTRAINT "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey"
    FOREIGN KEY ("staffSharedReadUpdatedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- 2. MerchantCsPolicyAudit: append-only immutable policy & takeover audit log
CREATE TABLE "MerchantCsPolicyAudit" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "actorUserId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "previousMode" TEXT,
    "nextMode" TEXT,
    "targetRef" TEXT,
    "previousClaimantUserId" INTEGER,
    "nextClaimantUserId" INTEGER,
    "reasonCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MerchantCsPolicyAudit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MerchantCsPolicyAudit_action_check" CHECK (
        "action" IN ('shared_read_toggled', 'owner_takeover_pre_sales', 'owner_takeover_after_sales')
    ),
    CONSTRAINT "MerchantCsPolicyAudit_shared_read_check" CHECK (
        "action" <> 'shared_read_toggled'
        OR (
            "previousMode" IS NOT NULL
            AND "nextMode" IS NOT NULL
            AND "previousMode" IN ('strict', 'shared_read')
            AND "nextMode" IN ('strict', 'shared_read')
            AND "previousMode" <> "nextMode"
            AND "targetRef" IS NULL
            AND "previousClaimantUserId" IS NULL
            AND "nextClaimantUserId" IS NULL
        )
    ),
    CONSTRAINT "MerchantCsPolicyAudit_takeover_check" CHECK (
        "action" NOT IN ('owner_takeover_pre_sales', 'owner_takeover_after_sales')
        OR (
            "targetRef" IS NOT NULL
            AND length(btrim("targetRef")) > 0
            AND "previousClaimantUserId" IS NOT NULL
            AND "nextClaimantUserId" IS NOT NULL
            AND "previousClaimantUserId" <> "nextClaimantUserId"
            AND "previousMode" IS NULL
            AND "nextMode" IS NULL
        )
    ),
    CONSTRAINT "MerchantCsPolicyAudit_reasonCode_check" CHECK (
        "reasonCode" IS NULL
        OR "reasonCode" IN (
            'owner_enable_collaboration',
            'owner_disable_strict_default',
            'owner_policy_update',
            'owner_force_takeover'
        )
    ),
    CONSTRAINT "MerchantCsPolicyAudit_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsPolicyAudit_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsPolicyAudit_previousClaimantUserId_fkey" FOREIGN KEY ("previousClaimantUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsPolicyAudit_nextClaimantUserId_fkey" FOREIGN KEY ("nextClaimantUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "MerchantCsPolicyAudit_merchantId_createdAt_id_idx" ON "MerchantCsPolicyAudit"("merchantId", "createdAt" DESC, "id" DESC);
CREATE INDEX "MerchantCsPolicyAudit_actorUserId_createdAt_idx" ON "MerchantCsPolicyAudit"("actorUserId", "createdAt" DESC);

CREATE OR REPLACE FUNCTION public.cs_policy_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'MerchantCsPolicyAudit is immutable and cannot be updated or deleted';
END;
$$;

CREATE TRIGGER "MerchantCsPolicyAudit_immutable_trg"
BEFORE UPDATE OR DELETE ON "MerchantCsPolicyAudit"
FOR EACH ROW
EXECUTE FUNCTION public.cs_policy_audit_immutable();

-- 3. MerchantCsDutyState: PostgreSQL manual reception duty state anchored to MerchantStaff.id
CREATE TABLE "MerchantCsDutyState" (
    "merchantId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "staffId" INTEGER,
    "dutyStatus" TEXT NOT NULL DEFAULT 'offline',
    "statusUpdatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedByUserId" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MerchantCsDutyState_pkey" PRIMARY KEY ("merchantId", "userId"),
    CONSTRAINT "MerchantCsDutyState_dutyStatus_check" CHECK ("dutyStatus" IN ('active', 'paused', 'offline')),
    CONSTRAINT "MerchantCsDutyState_version_check" CHECK ("version" >= 0),
    CONSTRAINT "MerchantCsDutyState_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsDutyState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsDutyState_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "MerchantStaff"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MerchantCsDutyState_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "MerchantCsDutyState_merchantId_dutyStatus_idx" ON "MerchantCsDutyState"("merchantId", "dutyStatus");
CREATE INDEX "MerchantCsDutyState_userId_idx" ON "MerchantCsDutyState"("userId");

-- 4. PreSalesConversation: terminal handler tenure anchor & claim epoch
ALTER TABLE "PreSalesConversation"
    ADD COLUMN "lastHandledByUserId" INTEGER,
    ADD COLUMN "lastHandledStaffId" INTEGER,
    ADD COLUMN "claimEpoch" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "PreSalesConversation"
    ADD CONSTRAINT "PreSalesConversation_claimEpoch_check" CHECK ("claimEpoch" >= 0) NOT VALID,
    ADD CONSTRAINT "PreSalesConversation_lastHandledByUserId_fkey"
        FOREIGN KEY ("lastHandledByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID,
    ADD CONSTRAINT "PreSalesConversation_lastHandledStaffId_fkey"
        FOREIGN KEY ("lastHandledStaffId") REFERENCES "MerchantStaff"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

CREATE OR REPLACE FUNCTION public.cs_sync_presales_last_handled()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_staff_id INTEGER;
BEGIN
    IF NEW."claimEpoch" = OLD."claimEpoch"
       AND NEW."lastHandledByUserId" IS NOT DISTINCT FROM OLD."lastHandledByUserId"
       AND NEW."lastHandledStaffId" IS NOT DISTINCT FROM OLD."lastHandledStaffId"
    THEN
        IF NEW."receptionStatus" = 'human_active'
           AND NEW."claimedByUserId" IS NOT NULL
           AND (
               NEW."claimedByUserId" IS DISTINCT FROM OLD."claimedByUserId"
               OR OLD."receptionStatus" IS DISTINCT FROM 'human_active'
           )
        THEN
            SELECT s."id" INTO v_staff_id
            FROM public."MerchantStaff" s
            WHERE s."merchantId" = NEW."merchantId"
              AND s."userId" = NEW."claimedByUserId"
              AND s."status" = 'active'
            LIMIT 1;
            NEW."lastHandledByUserId" := NEW."claimedByUserId";
            NEW."lastHandledStaffId" := v_staff_id;
            NEW."claimEpoch" := OLD."claimEpoch" + 1;
        ELSIF OLD."status" <> 'closed' AND NEW."status" = 'closed' THEN
            IF OLD."receptionStatus" = 'human_active' AND OLD."claimedByUserId" IS NOT NULL THEN
                v_staff_id := OLD."lastHandledStaffId";
                IF v_staff_id IS NULL THEN
                    SELECT s."id" INTO v_staff_id
                    FROM public."MerchantStaff" s
                    WHERE s."merchantId" = NEW."merchantId"
                      AND s."userId" = OLD."claimedByUserId"
                      AND s."status" = 'active'
                    LIMIT 1;
                END IF;
                NEW."lastHandledByUserId" := OLD."claimedByUserId";
                NEW."lastHandledStaffId" := v_staff_id;
            END IF;
            NEW."claimEpoch" := OLD."claimEpoch" + 1;
        ELSIF OLD."claimedByUserId" IS NOT NULL AND NEW."claimedByUserId" IS NULL THEN
            NEW."lastHandledByUserId" := NULL;
            NEW."lastHandledStaffId" := NULL;
            NEW."claimEpoch" := OLD."claimEpoch" + 1;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "PreSalesConversation_sync_last_handled_trg"
BEFORE UPDATE ON "PreSalesConversation"
FOR EACH ROW
EXECUTE FUNCTION public.cs_sync_presales_last_handled();

-- 5. SupportTicket: dual tenure anchors (assigneeStaffId + lastHandledStaffId) & dual epochs (claimEpoch + assignmentEpoch)
ALTER TABLE "SupportTicket"
    ADD COLUMN "assigneeStaffId" INTEGER,
    ADD COLUMN "assignmentEpoch" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "lastHandledByUserId" INTEGER,
    ADD COLUMN "lastHandledStaffId" INTEGER,
    ADD COLUMN "claimEpoch" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "SupportTicket"
    ADD CONSTRAINT "SupportTicket_claimEpoch_check" CHECK ("claimEpoch" >= 0) NOT VALID,
    ADD CONSTRAINT "SupportTicket_assignmentEpoch_check" CHECK ("assignmentEpoch" >= 0) NOT VALID,
    ADD CONSTRAINT "SupportTicket_lastHandledByUserId_fkey"
        FOREIGN KEY ("lastHandledByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID,
    ADD CONSTRAINT "SupportTicket_lastHandledStaffId_fkey"
        FOREIGN KEY ("lastHandledStaffId") REFERENCES "MerchantStaff"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID,
    ADD CONSTRAINT "SupportTicket_assigneeStaffId_fkey"
        FOREIGN KEY ("assigneeStaffId") REFERENCES "MerchantStaff"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

CREATE OR REPLACE FUNCTION public.cs_sync_support_ticket_last_handled()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_staff_id INTEGER;
BEGIN
    IF NEW."channel" = 'merchant' THEN
        -- Guard 1: legacy writer reception/status transitions (never double-increments P1 writers)
        IF NEW."claimEpoch" = OLD."claimEpoch"
           AND NEW."lastHandledByUserId" IS NOT DISTINCT FROM OLD."lastHandledByUserId"
           AND NEW."lastHandledStaffId" IS NOT DISTINCT FROM OLD."lastHandledStaffId"
        THEN
            IF NEW."receptionStatus" = 'human_active'
               AND NEW."claimedByUserId" IS NOT NULL
               AND (
                   NEW."claimedByUserId" IS DISTINCT FROM OLD."claimedByUserId"
                   OR OLD."receptionStatus" IS DISTINCT FROM 'human_active'
               )
            THEN
                SELECT s."id" INTO v_staff_id
                FROM public."MerchantStaff" s
                WHERE s."merchantId" = NEW."merchantId"
                  AND s."userId" = NEW."claimedByUserId"
                  AND s."status" = 'active'
                LIMIT 1;
                NEW."lastHandledByUserId" := NEW."claimedByUserId";
                NEW."lastHandledStaffId" := v_staff_id;
                NEW."claimEpoch" := OLD."claimEpoch" + 1;
            ELSIF OLD."status" = 'resolved' AND NEW."status" = 'open' THEN
                NEW."lastHandledByUserId" := NULL;
                NEW."lastHandledStaffId" := NULL;
                NEW."claimEpoch" := OLD."claimEpoch" + 1;
            ELSIF (OLD."status" NOT IN ('resolved', 'closed') AND NEW."status" IN ('resolved', 'closed'))
               OR (OLD."status" = 'resolved' AND NEW."status" = 'closed')
            THEN
                IF OLD."receptionStatus" = 'human_active' AND OLD."claimedByUserId" IS NOT NULL THEN
                    v_staff_id := OLD."lastHandledStaffId";
                    IF v_staff_id IS NULL THEN
                        SELECT s."id" INTO v_staff_id
                        FROM public."MerchantStaff" s
                        WHERE s."merchantId" = NEW."merchantId"
                          AND s."userId" = OLD."claimedByUserId"
                          AND s."status" = 'active'
                        LIMIT 1;
                    END IF;
                    NEW."lastHandledByUserId" := OLD."claimedByUserId";
                    NEW."lastHandledStaffId" := v_staff_id;
                END IF;
                NEW."claimEpoch" := OLD."claimEpoch" + 1;
            ELSIF OLD."claimedByUserId" IS NOT NULL AND NEW."claimedByUserId" IS NULL THEN
                -- Covers ALL remaining claim releases/timeouts/revocations including legacy `resolved + human_active`
                NEW."lastHandledByUserId" := NULL;
                NEW."lastHandledStaffId" := NULL;
                NEW."claimEpoch" := OLD."claimEpoch" + 1;
            END IF;
        END IF;

        -- Guard 2: legacy writer assignment changes (independent of claimEpoch)
        IF NEW."assignmentEpoch" = OLD."assignmentEpoch"
           AND NEW."assigneeStaffId" IS NOT DISTINCT FROM OLD."assigneeStaffId"
           AND NEW."assigneeUserId" IS DISTINCT FROM OLD."assigneeUserId"
        THEN
            IF NEW."assigneeUserId" IS NULL THEN
                NEW."assigneeStaffId" := NULL;
            ELSE
                SELECT s."id" INTO v_staff_id
                FROM public."MerchantStaff" s
                WHERE s."merchantId" = NEW."merchantId"
                  AND s."userId" = NEW."assigneeUserId"
                  AND s."status" = 'active'
                LIMIT 1;
                NEW."assigneeStaffId" := v_staff_id;
            END IF;
            NEW."assignmentEpoch" := OLD."assignmentEpoch" + 1;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "SupportTicket_sync_last_handled_trg"
BEFORE UPDATE ON "SupportTicket"
FOR EACH ROW
EXECUTE FUNCTION public.cs_sync_support_ticket_last_handled();
