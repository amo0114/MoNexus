-- New, initially empty tables. No mutation of existing production rows.
CREATE TABLE "BrowsingHistoryState" (
  "userId" INTEGER NOT NULL,
  "generation" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "BrowsingHistoryState_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "BrowsingHistoryState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "BrowsingHistoryItem" (
  "userId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "lastViewedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "BrowsingHistoryItem_pkey" PRIMARY KEY ("userId", "productId"),
  CONSTRAINT "BrowsingHistoryItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "BrowsingHistoryState" ("userId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BrowsingHistoryItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "BrowsingHistoryItem_userId_lastViewedAt_productId_idx" ON "BrowsingHistoryItem" ("userId", "lastViewedAt" DESC, "productId" DESC);
CREATE INDEX "BrowsingHistoryItem_lastViewedAt_idx" ON "BrowsingHistoryItem" ("lastViewedAt");
CREATE INDEX "BrowsingHistoryItem_productId_idx" ON "BrowsingHistoryItem" ("productId");
