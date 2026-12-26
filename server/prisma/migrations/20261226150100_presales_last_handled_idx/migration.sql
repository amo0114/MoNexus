CREATE INDEX CONCURRENTLY IF NOT EXISTS "PreSalesConversation_merchant_lastHandled_idx"
ON "PreSalesConversation"("merchantId", "lastHandledByUserId", "status");
