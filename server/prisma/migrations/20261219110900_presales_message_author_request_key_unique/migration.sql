CREATE UNIQUE INDEX CONCURRENTLY "PreSalesMessage_author_request_key" ON "PreSalesMessage"("authorUserId", "requestKey") WHERE "authorUserId" IS NOT NULL AND "requestKey" IS NOT NULL;
