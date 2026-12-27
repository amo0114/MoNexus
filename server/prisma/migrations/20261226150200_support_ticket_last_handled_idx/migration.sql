CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportTicket_merchant_lastHandled_idx"
ON "SupportTicket"("merchantId", "channel", "lastHandledByUserId", "status");
