-- Optional per-cover display metadata. No Product rewrite and no legacy-media fetch.
CREATE TABLE "ProductCoverPreview" (
    "originalUrl" VARCHAR(2048) NOT NULL,
    "previewUrl" VARCHAR(2048) NOT NULL,
    "originalObjectId" INTEGER NOT NULL,
    "previewObjectId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductCoverPreview_pkey" PRIMARY KEY ("originalUrl"),
    CONSTRAINT "ProductCoverPreview_originalObjectId_fkey" FOREIGN KEY ("originalObjectId") REFERENCES "StoredObject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProductCoverPreview_previewObjectId_fkey" FOREIGN KEY ("previewObjectId") REFERENCES "StoredObject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ProductCoverPreview_originalObjectId_idx" ON "ProductCoverPreview"("originalObjectId");
CREATE INDEX "ProductCoverPreview_previewObjectId_idx" ON "ProductCoverPreview"("previewObjectId");
