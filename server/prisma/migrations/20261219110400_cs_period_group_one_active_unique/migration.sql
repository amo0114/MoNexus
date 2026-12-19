CREATE UNIQUE INDEX CONCURRENTLY "CustomerServicePeriodGroup_one_active_per_merchant" ON "CustomerServicePeriodGroup"("merchantId") WHERE "status" = 'active';
