-- CreateTable
CREATE TABLE "ConversationReceiptState" (
    "id" SERIAL NOT NULL,
    "conversationType" TEXT NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "readerSide" TEXT NOT NULL,
    "lastViewedPublicMessageId" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ConversationReceiptState_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ConversationReceiptState_conversationType_check" CHECK ("conversationType" IN ('pre_sales', 'support')),
    CONSTRAINT "ConversationReceiptState_readerSide_check" CHECK ("readerSide" IN ('merchant')),
    CONSTRAINT "ConversationReceiptState_lastViewedPublicMessageId_check" CHECK ("lastViewedPublicMessageId" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "ConversationReceiptState_type_side_conv_key" ON "ConversationReceiptState"("conversationType", "readerSide", "conversationId");
