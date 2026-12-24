CREATE INDEX CONCURRENTLY "SupportTicket_requester_channel_visible_id_idx"
ON "SupportTicket"("requesterUserId", "channel", "lastVisibleActivityAt" DESC, "id" DESC);
