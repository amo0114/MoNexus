CREATE INDEX CONCURRENTLY IF NOT EXISTS "PreSalesConversation_merchant_claimed_status_idx"
ON "PreSalesConversation"("merchantId", "claimedByUserId", "status");
