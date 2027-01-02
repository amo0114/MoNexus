-- Active-subscriber Telegram-bind welcome media pass (30d / 500GB)
-- Safe additive migration: creates new lifetime claim table and widens CHECK constraints
-- in canonical lock order (User -> MediaPass -> MediaEntitlementGrant -> MediaEntitlementOutbox).

CREATE TABLE "MediaTgBindGiftClaim" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "telegramId" VARCHAR(32) NOT NULL,
    "passId" INTEGER NOT NULL,
    "grantId" INTEGER NOT NULL,
    "operationKey" TEXT NOT NULL,
    "qualifyingSource" VARCHAR(32) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaTgBindGiftClaim_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MediaTgBindGiftClaim_qualifyingSource_chk" CHECK ("qualifyingSource" IN ('xboard_live', 'local_order'))
);

CREATE UNIQUE INDEX "MediaTgBindGiftClaim_userId_key" ON "MediaTgBindGiftClaim"("userId");
CREATE UNIQUE INDEX "MediaTgBindGiftClaim_telegramId_key" ON "MediaTgBindGiftClaim"("telegramId");
CREATE UNIQUE INDEX "MediaTgBindGiftClaim_passId_key" ON "MediaTgBindGiftClaim"("passId");
CREATE UNIQUE INDEX "MediaTgBindGiftClaim_grantId_key" ON "MediaTgBindGiftClaim"("grantId");
CREATE UNIQUE INDEX "MediaTgBindGiftClaim_operationKey_key" ON "MediaTgBindGiftClaim"("operationKey");

ALTER TABLE "MediaTgBindGiftClaim" ADD CONSTRAINT "MediaTgBindGiftClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaTgBindGiftClaim" ADD CONSTRAINT "MediaTgBindGiftClaim_passId_fkey" FOREIGN KEY ("passId") REFERENCES "MediaPass"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaTgBindGiftClaim" ADD CONSTRAINT "MediaTgBindGiftClaim_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "MediaEntitlementGrant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MediaEntitlementGrant" DROP CONSTRAINT "MediaEntitlementGrant_source_chk";
ALTER TABLE "MediaEntitlementGrant" ADD CONSTRAINT "MediaEntitlementGrant_source_chk"
    CHECK ("source" IN ('order', 'legacy_migration', 'admin_grant', 'tg_bind_gift')) NOT VALID;
ALTER TABLE "MediaEntitlementGrant" VALIDATE CONSTRAINT "MediaEntitlementGrant_source_chk";

ALTER TABLE "MediaEntitlementOutbox" DROP CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
ALTER TABLE "MediaEntitlementOutbox" ADD CONSTRAINT "MediaEntitlementOutbox_eventType_chk"
    CHECK ("eventType" IN ('policy_sync', 'provision_and_sync', 'expiry_reminder', 'purge_pending', 'fulfillment_cancel')) NOT VALID;
ALTER TABLE "MediaEntitlementOutbox" VALIDATE CONSTRAINT "MediaEntitlementOutbox_eventType_chk";
