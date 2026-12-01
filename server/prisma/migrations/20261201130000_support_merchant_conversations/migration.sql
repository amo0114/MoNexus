-- AlterTable
ALTER TABLE "SupportTicket" ADD COLUMN     "escalatedAt" TIMESTAMP(3),
ADD COLUMN     "escalatedByRole" TEXT,
ADD COLUMN     "platformRespondedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MerchantStaff" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "invitedByUserId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" INTEGER,

    CONSTRAINT "MerchantStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MerchantStaffInvite" (
    "id" SERIAL NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdByUserId" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "usedByUserId" INTEGER,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MerchantStaffInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MerchantStaff_merchantId_status_idx" ON "MerchantStaff"("merchantId", "status");

-- CreateIndex
CREATE INDEX "MerchantStaff_userId_status_idx" ON "MerchantStaff"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantStaffInvite_tokenHash_key" ON "MerchantStaffInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "MerchantStaffInvite_merchantId_createdAt_idx" ON "MerchantStaffInvite"("merchantId", "createdAt");

-- AddForeignKey
ALTER TABLE "MerchantStaff" ADD CONSTRAINT "MerchantStaff_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaff" ADD CONSTRAINT "MerchantStaff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaff" ADD CONSTRAINT "MerchantStaff_invitedByUserId_fkey" FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaff" ADD CONSTRAINT "MerchantStaff_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaffInvite" ADD CONSTRAINT "MerchantStaffInvite_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaffInvite" ADD CONSTRAINT "MerchantStaffInvite_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantStaffInvite" ADD CONSTRAINT "MerchantStaffInvite_usedByUserId_fkey" FOREIGN KEY ("usedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- At most one active staff row per user (one shop per staff member); not expressible in Prisma.
CREATE UNIQUE INDEX "MerchantStaff_one_active_per_user" ON "MerchantStaff"("userId") WHERE "status" = 'active';
