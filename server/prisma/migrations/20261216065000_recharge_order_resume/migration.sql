-- Additive: existing clients do not need this optional, short-lived navigation hint.
CREATE TABLE "RechargeOrderResume" (
    "orderId" UUID NOT NULL,
    "productId" INTEGER NOT NULL CHECK ("productId" > 0),
    "offerId" INTEGER CHECK ("offerId" > 0),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RechargeOrderResume_pkey" PRIMARY KEY ("orderId"),
    CONSTRAINT "RechargeOrderResume_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "RechargeOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "RechargeOrderResume_expiresAt_orderId_idx" ON "RechargeOrderResume"("expiresAt", "orderId");
