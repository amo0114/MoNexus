CREATE UNIQUE INDEX CONCURRENTLY "CustomerServiceEntitlement_one_active_per_merchant" ON "CustomerServiceEntitlement"("merchantId") WHERE "status" = 'active';
