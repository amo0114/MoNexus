-- Single-statement CONCURRENTLY index for per-user FEFO lot picking and lazy expiry checks.
CREATE INDEX CONCURRENTLY "PointLot_user_bucket_expiry_idx"
    ON "PointLot"("userId", "bucket", "expiresAt", "id")
    WHERE "availablePoints" > 0;
