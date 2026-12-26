CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportTicket_merchant_claimed_status_idx"
ON "SupportTicket"("merchantId", "channel", "claimedByUserId", "status");
