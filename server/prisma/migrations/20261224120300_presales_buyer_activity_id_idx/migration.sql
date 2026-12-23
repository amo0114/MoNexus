-- CreateIndex
CREATE INDEX CONCURRENTLY "PreSalesConversation_buyerUserId_lastActivityAt_id_idx" ON "PreSalesConversation"("buyerUserId", "lastActivityAt" DESC, "id" DESC);
