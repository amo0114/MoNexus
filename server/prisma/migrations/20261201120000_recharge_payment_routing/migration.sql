CREATE TABLE "RechargeProviderMaintenance" (
    "provider" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "endsAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedBy" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RechargeProviderMaintenance_pkey" PRIMARY KEY ("provider")
);

ALTER TABLE "RechargeQuote" ADD COLUMN "switchFromOrderId" UUID;
ALTER TABLE "PaymentAttempt" ADD COLUMN "terminalEvidence" JSONB;

CREATE TABLE "RechargePaymentSwitch" (
    "sourceOrderId" UUID NOT NULL,
    "successorOrderId" UUID NOT NULL,
    CONSTRAINT "RechargePaymentSwitch_pkey" PRIMARY KEY ("sourceOrderId"),
    CONSTRAINT "RechargePaymentSwitch_sourceOrderId_fkey" FOREIGN KEY ("sourceOrderId") REFERENCES "RechargeOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RechargePaymentSwitch_successorOrderId_fkey" FOREIGN KEY ("successorOrderId") REFERENCES "RechargeOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "RechargePaymentSwitch_successorOrderId_key" ON "RechargePaymentSwitch"("successorOrderId");
