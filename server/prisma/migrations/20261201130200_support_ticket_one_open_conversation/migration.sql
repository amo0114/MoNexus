CREATE UNIQUE INDEX CONCURRENTLY "SupportTicket_one_open_conversation_per_order" ON "SupportTicket"("orderId", "requesterUserId") WHERE "channel" = 'merchant' AND "status" <> 'closed';
