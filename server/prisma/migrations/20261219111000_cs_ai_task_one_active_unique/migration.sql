CREATE UNIQUE INDEX CONCURRENTLY "CustomerServiceAiTask_one_active_per_conversation" ON "CustomerServiceAiTask"("channel", "conversationId") WHERE "status" IN ('pending', 'leased');
