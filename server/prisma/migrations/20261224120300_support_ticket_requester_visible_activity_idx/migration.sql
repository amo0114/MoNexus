-- CreateIndex
CREATE INDEX CONCURRENTLY "SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx" ON "SupportTicket"("requesterUserId", "lastVisibleActivityAt" DESC, "id" DESC);
