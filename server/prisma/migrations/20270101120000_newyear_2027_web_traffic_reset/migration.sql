-- 2027 New Year web-only traffic reset benefit (strictly isolated from QQ bot welcome reset)
-- and idempotent grant notification mail ledger.

ALTER TABLE "TrafficResetBenefitGrant"
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'qq',
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "targetAccountLinkId" UUID;

ALTER TABLE "TrafficResetBenefitGrant"
  ADD CONSTRAINT "TrafficResetBenefitGrant_targetAccountLinkId_fkey"
  FOREIGN KEY ("targetAccountLinkId") REFERENCES "XboardAccountLink"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "TrafficResetBenefitGrant"
  VALIDATE CONSTRAINT "TrafficResetBenefitGrant_targetAccountLinkId_fkey";

ALTER TABLE "TrafficResetBenefitGrant"
  ADD CONSTRAINT "traffic_reset_balance_v2_check"
  CHECK (
    (
      ("benefitCode" = 'welcome_traffic_reset_v1' AND "channel" = 'qq')
      OR (
        "benefitCode" = 'newyear_2027_web_reset_v1'
        AND "channel" = 'web'
        AND "expiresAt" IS NOT NULL
        AND "targetAccountLinkId" IS NOT NULL
      )
    )
    AND "granted" = 1
    AND "reserved" >= 0
    AND "consumed" >= 0
    AND "reserved" + "consumed" <= "granted"
    AND "version" >= 0
  ) NOT VALID;

ALTER TABLE "TrafficResetBenefitGrant"
  VALIDATE CONSTRAINT "traffic_reset_balance_v2_check";

ALTER TABLE "TrafficResetBenefitGrant" DROP CONSTRAINT "traffic_reset_balance_check";

ALTER TABLE "TrafficResetIntent"
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'qq',
  ADD COLUMN "benefitCode" TEXT NOT NULL DEFAULT 'welcome_traffic_reset_v1';

ALTER TABLE "TrafficResetIntent"
  ALTER COLUMN "chatBindingId" DROP NOT NULL;

ALTER TABLE "TrafficResetIntent" ADD CONSTRAINT "traffic_reset_intent_channel_check"
  CHECK (
    ("channel" = 'qq' AND "benefitCode" = 'welcome_traffic_reset_v1' AND "chatBindingId" IS NOT NULL)
    OR ("channel" = 'web' AND "benefitCode" = 'newyear_2027_web_reset_v1' AND "chatBindingId" IS NULL)
  ) NOT VALID;

ALTER TABLE "TrafficResetIntent"
  VALIDATE CONSTRAINT "traffic_reset_intent_channel_check";

ALTER TABLE "XboardTrafficResetOperation"
  ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'qq';

ALTER TABLE "XboardTrafficResetOperation" ADD CONSTRAINT "traffic_reset_operation_channel_check"
  CHECK (
    ("channel" = 'qq' AND "benefitCodeSnapshot" = 'welcome_traffic_reset_v1')
    OR ("channel" = 'web' AND "benefitCodeSnapshot" = 'newyear_2027_web_reset_v1')
  ) NOT VALID;

ALTER TABLE "XboardTrafficResetOperation"
  VALIDATE CONSTRAINT "traffic_reset_operation_channel_check";

CREATE TABLE "TrafficResetGrantMail" (
  "id" UUID NOT NULL,
  "grantId" UUID NOT NULL,
  "userId" INTEGER NOT NULL,
  "benefitCode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseUntil" TIMESTAMP(3),
  "leaseToken" UUID,
  "sentAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TrafficResetGrantMail_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TrafficResetGrantMail_status_check"
    CHECK ("status" IN ('pending', 'sending', 'sent', 'uncertain', 'failed') AND "attempts" >= 0)
);

CREATE UNIQUE INDEX "TrafficResetGrantMail_grantId_key" ON "TrafficResetGrantMail"("grantId");
CREATE UNIQUE INDEX "TrafficResetGrantMail_userId_benefitCode_key" ON "TrafficResetGrantMail"("userId", "benefitCode");
CREATE INDEX "TrafficResetGrantMail_status_nextAttemptAt_leaseUntil_idx"
  ON "TrafficResetGrantMail"("status", "nextAttemptAt", "leaseUntil");

ALTER TABLE "TrafficResetGrantMail"
  ADD CONSTRAINT "TrafficResetGrantMail_grantId_fkey"
  FOREIGN KEY ("grantId") REFERENCES "TrafficResetBenefitGrant"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TrafficResetGrantMail"
  ADD CONSTRAINT "TrafficResetGrantMail_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
