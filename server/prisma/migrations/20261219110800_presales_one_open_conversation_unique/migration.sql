CREATE UNIQUE INDEX CONCURRENTLY "PreSalesConversation_one_open_per_buyer_merchant_group" ON "PreSalesConversation"("buyerUserId", "merchantId", "servicePeriodGroupId") WHERE "status" = 'open';
