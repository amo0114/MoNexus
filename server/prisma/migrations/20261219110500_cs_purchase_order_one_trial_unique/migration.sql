CREATE UNIQUE INDEX CONCURRENTLY "CustomerServicePurchaseOrder_one_trial_per_merchant" ON "CustomerServicePurchaseOrder"("merchantId") WHERE "planTypeSnapshot" = 'trial';
