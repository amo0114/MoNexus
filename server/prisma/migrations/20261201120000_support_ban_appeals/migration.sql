-- AlterTable
ALTER TABLE "SupportTicket" ADD COLUMN     "accountBanId" UUID,
ADD COLUMN     "appealOutcome" TEXT;

-- CreateTable
CREATE TABLE "BanAppealToken" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "accountBanId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BanAppealToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BanAppealToken_tokenHash_key" ON "BanAppealToken"("tokenHash");

-- CreateIndex
CREATE INDEX "BanAppealToken_userId_expiresAt_idx" ON "BanAppealToken"("userId", "expiresAt");

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_accountBanId_fkey" FOREIGN KEY ("accountBanId") REFERENCES "AccountBan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BanAppealToken" ADD CONSTRAINT "BanAppealToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BanAppealToken" ADD CONSTRAINT "BanAppealToken_accountBanId_fkey" FOREIGN KEY ("accountBanId") REFERENCES "AccountBan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
