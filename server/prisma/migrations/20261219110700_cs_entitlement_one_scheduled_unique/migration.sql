CREATE UNIQUE INDEX CONCURRENTLY "CustomerServiceEntitlement_one_scheduled_per_merchant" ON "CustomerServiceEntitlement"("merchantId") WHERE "status" = 'scheduled';
