-- CreateIndex
CREATE INDEX CONCURRENTLY "SupportTicketMessage_ticketId_visibility_id_idx" ON "SupportTicketMessage"("ticketId", "visibility", "id" DESC);
