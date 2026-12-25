CREATE INDEX CONCURRENTLY "PreSalesConversation_buyer_status_activity_id_idx"
ON "PreSalesConversation"("buyerUserId", "status", "lastActivityAt" DESC, "id" DESC);
