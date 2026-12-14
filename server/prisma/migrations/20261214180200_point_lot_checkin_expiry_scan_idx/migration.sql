-- Single-statement CONCURRENTLY index for the background check-in point expiry scan.
CREATE INDEX CONCURRENTLY "PointLot_checkin_expiry_scan_idx"
    ON "PointLot"("expiresAt", "userId", "id")
    WHERE "bucket" = 'checkin' AND "availablePoints" > 0 AND "expiresAt" IS NOT NULL;
