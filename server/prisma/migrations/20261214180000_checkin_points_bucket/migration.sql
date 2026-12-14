-- Check-in vs general dual-bucket point accounting, rolling expiry and stock reclassification support.
-- Additive columns + backfilled general projections; indexes live in separate CONCURRENTLY migrations.

-- 1. PointAccount: dual-bucket projections (backfill existing balances into general)
ALTER TABLE "PointAccount"
    ADD COLUMN "generalBalance" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "generalFrozen" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "checkinBalance" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "checkinFrozen" INTEGER NOT NULL DEFAULT 0;

UPDATE "PointAccount"
SET "generalBalance" = "balance",
    "generalFrozen" = "frozenBalance",
    "checkinBalance" = 0,
    "checkinFrozen" = 0;

ALTER TABLE "PointAccount"
    ADD CONSTRAINT "PointAccount_bucket_nonneg_check"
    CHECK ("generalBalance" >= 0 AND "generalFrozen" >= 0 AND "checkinBalance" >= 0 AND "checkinFrozen" >= 0);

-- Projection consistency guard for mixed-version safety (P0-02 / P0-R2-02):
-- 1. Legacy single-bucket INSERTs / UPDATEs on accounts that have NEVER entered the
--    dual-bucket lifecycle (OLD.checkinBalance = 0, OLD.checkinFrozen = 0, AND no
--    historical/active check-in PointLot rows) automatically mirror total balance/frozen
--    into generalBalance/generalFrozen.
-- 2. Once an account has ANY check-in balance, check-in freeze, OR historical check-in
--    lot (including fully spent lots that could be refunded), any legacy single-bucket
--    UPDATE mutating balance/frozenBalance without updating bucket columns fails closed,
--    blocking silent projection drift and old-writer check-in refund/spend corruption.
-- 3. Any explicit write where balance != general + checkin or frozen != general + checkin
--    fails closed.
CREATE OR REPLACE FUNCTION sync_point_account_bucket_projections()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."balance" <> NEW."generalBalance" + NEW."checkinBalance" THEN
            IF NEW."generalBalance" = 0 AND NEW."checkinBalance" = 0 THEN
                NEW."generalBalance" := NEW."balance";
            ELSE
                RAISE EXCEPTION 'PointAccount bucket balance mismatch: balance=% != general=% + checkin=%',
                    NEW."balance", NEW."generalBalance", NEW."checkinBalance";
            END IF;
        END IF;
        IF NEW."frozenBalance" <> NEW."generalFrozen" + NEW."checkinFrozen" THEN
            IF NEW."generalFrozen" = 0 AND NEW."checkinFrozen" = 0 THEN
                NEW."generalFrozen" := NEW."frozenBalance";
            ELSE
                RAISE EXCEPTION 'PointAccount bucket frozen mismatch: frozen=% != general=% + checkin=%',
                    NEW."frozenBalance", NEW."generalFrozen", NEW."checkinFrozen";
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    -- UPDATE path: require BOTH checkin projections = 0 AND no check-in PointLot history
    IF NEW."balance" <> NEW."generalBalance" + NEW."checkinBalance" THEN
        IF NEW."generalBalance" = OLD."generalBalance"
           AND NEW."checkinBalance" = OLD."checkinBalance"
           AND OLD."checkinBalance" = 0
           AND OLD."checkinFrozen" = 0
           AND NOT EXISTS (
               SELECT 1 FROM "PointLot"
               WHERE "userId" = NEW."userId" AND "bucket" = 'checkin'
           ) THEN
            NEW."generalBalance" := NEW."balance";
        ELSE
            RAISE EXCEPTION 'PointAccount bucket balance mismatch (or legacy writer on dual-bucket account): balance=% != general=% + checkin=%',
                NEW."balance", NEW."generalBalance", NEW."checkinBalance";
        END IF;
    END IF;

    IF NEW."frozenBalance" <> NEW."generalFrozen" + NEW."checkinFrozen" THEN
        IF NEW."generalFrozen" = OLD."generalFrozen"
           AND NEW."checkinFrozen" = OLD."checkinFrozen"
           AND OLD."checkinBalance" = 0
           AND OLD."checkinFrozen" = 0
           AND NOT EXISTS (
               SELECT 1 FROM "PointLot"
               WHERE "userId" = NEW."userId" AND "bucket" = 'checkin'
           ) THEN
            NEW."generalFrozen" := NEW."frozenBalance";
        ELSE
            RAISE EXCEPTION 'PointAccount bucket frozen mismatch (or legacy writer on dual-bucket account): frozen=% != general=% + checkin=%',
                NEW."frozenBalance", NEW."generalFrozen", NEW."checkinFrozen";
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "PointAccount_bucket_projection_guard"
BEFORE INSERT OR UPDATE ON "PointAccount"
FOR EACH ROW
EXECUTE FUNCTION sync_point_account_bucket_projections();

-- 2. PointLog: optional bucket classification for display and auditing
ALTER TABLE "PointLog"
    ADD COLUMN "bucket" TEXT;

ALTER TABLE "PointLog"
    ADD CONSTRAINT "PointLog_bucket_check"
    CHECK ("bucket" IS NULL OR "bucket" IN ('general', 'checkin', 'mixed'));

-- 3. PointLot: bucket, rolling expiry, grace tracking, expired/reclassified counters
ALTER TABLE "PointLot"
    ADD COLUMN "bucket" TEXT NOT NULL DEFAULT 'general',
    ADD COLUMN "expiredPoints" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "reclassifiedPoints" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "expiresAt" TIMESTAMP(3),
    ADD COLUMN "graceApplied" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "originLotId" INTEGER;

ALTER TABLE "PointLot"
    ADD CONSTRAINT "PointLot_originLotId_fkey"
    FOREIGN KEY ("originLotId") REFERENCES "PointLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PointLot" DROP CONSTRAINT "PointLot_conservation_check";
ALTER TABLE "PointLot"
    ADD CONSTRAINT "PointLot_conservation_check"
    CHECK (
        "issuedPoints" > 0
        AND "availablePoints" >= 0
        AND "frozenPoints" >= 0
        AND "consumedPoints" >= 0
        AND "expiredPoints" >= 0
        AND "reclassifiedPoints" >= 0
        AND "issuedPoints"::bigint = "availablePoints"::bigint
            + "frozenPoints"::bigint
            + "consumedPoints"::bigint
            + "expiredPoints"::bigint
            + "reclassifiedPoints"::bigint
    );

ALTER TABLE "PointLot"
    ADD CONSTRAINT "PointLot_bucket_check"
    CHECK ("bucket" IN ('general', 'checkin'));

ALTER TABLE "PointLot"
    ADD CONSTRAINT "PointLot_general_no_expiry_check"
    CHECK ("bucket" <> 'general' OR "expiresAt" IS NULL);

ALTER TABLE "PointLot"
    ADD CONSTRAINT "PointLot_grace_checkin_only_check"
    CHECK ("graceApplied" = false OR "bucket" = 'checkin');

-- 4. WalletOperation & WalletAllocation: snapshot post-op bucket balances for exact replay and track expired/reclassified deltas
ALTER TABLE "WalletOperation"
    ADD COLUMN "generalBalanceAfter" INTEGER,
    ADD COLUMN "checkinBalanceAfter" INTEGER,
    ADD COLUMN "generalFrozenAfter" INTEGER,
    ADD COLUMN "checkinFrozenAfter" INTEGER;

ALTER TABLE "WalletAllocation"
    ADD COLUMN "expiredDelta" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "reclassifiedDelta" INTEGER NOT NULL DEFAULT 0;

-- 5. Order: snapshot deduction cap and actual bucket split at order creation
ALTER TABLE "Order"
    ADD COLUMN "checkinCapBpsSnapshot" INTEGER,
    ADD COLUMN "checkinPointsUsed" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "generalPointsUsed" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Order"
    ADD CONSTRAINT "Order_bucket_split_check"
    CHECK (
        "checkinPointsUsed" >= 0
        AND "generalPointsUsed" >= 0
        AND ("checkinCapBpsSnapshot" IS NULL OR ("checkinCapBpsSnapshot" >= 0 AND "checkinCapBpsSnapshot" <= 10000))
        AND ("checkinCapBpsSnapshot" IS NULL OR "checkinPointsUsed"::bigint + "generalPointsUsed"::bigint = "price"::bigint)
    );
