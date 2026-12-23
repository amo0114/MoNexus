-- Backfill buyer-visible activity safely across independent per-batch transactions:
-- 1) Jump across sparse ID gaps in O(log N) via PK index while capping each batch to [v_cursor, v_cursor + 1000).
-- 2) Step 1 locks the batch's SupportTicket rows in deterministic id ASC order (FOR NO KEY UPDATE), waiting for
--    any in-flight legacy/new writer (and public-message trigger) to commit BEFORE Step 2 runs.
-- 3) Step 2 executes as a separate READ COMMITTED statement with a fresh MVCC snapshot AFTER Step 1 holds
--    row locks on every row in v_batch_ids, preventing stale-snapshot overwrites of newly committed public
--    replies (R2-P1-01).
-- 4) Explicit COMMIT at the end of every batch releases all row locks before moving to the next batch (R2-P2-01),
--    with bounded retry on transient lock_timeout / deadlock_detected.
DO $$
DECLARE
  v_max_id integer;
  v_next_cursor bigint := 1;
  v_cursor bigint;
  v_batch_ids integer[];
  v_batch_size constant integer := 1000;
  v_attempts integer;
  v_batch_done boolean;
BEGIN
  SELECT MAX("id") INTO v_max_id FROM public."SupportTicket";
  COMMIT;
  IF v_max_id IS NULL THEN
    RETURN;
  END IF;

  LOOP
    SELECT MIN("id") INTO v_cursor
    FROM public."SupportTicket"
    WHERE "id" >= v_next_cursor
      AND "id" <= v_max_id;

    IF v_cursor IS NULL THEN
      COMMIT;
      EXIT;
    END IF;

    v_attempts := 0;
    v_batch_done := false;

    WHILE NOT v_batch_done LOOP
      v_attempts := v_attempts + 1;
      BEGIN
        -- Step 1: Lock target SupportTicket rows in deterministic id ASC order FIRST.
        SELECT COALESCE(array_agg(s."id" ORDER BY s."id"), ARRAY[]::integer[])
        INTO v_batch_ids
        FROM (
          SELECT st."id"
          FROM public."SupportTicket" st
          WHERE st."id" >= v_cursor
            AND st."id" < v_cursor + v_batch_size
          ORDER BY st."id" ASC
          FOR NO KEY UPDATE
        ) s;

        IF cardinality(v_batch_ids) > 0 THEN
          -- Step 2: Separate READ COMMITTED statement gets a fresh post-lock snapshot seeing all committed messages.
          UPDATE public."SupportTicket" t
          SET "lastVisibleActivityAt" = src."computedVisibleAt"
          FROM (
            SELECT
              st."id",
              COALESCE(
                (
                  SELECT MAX(m."createdAt")
                  FROM public."SupportTicketMessage" m
                  WHERE m."ticketId" = st."id"
                    AND m."visibility" = 'public'
                ),
                st."createdAt"
              ) AS "computedVisibleAt"
            FROM public."SupportTicket" st
            WHERE st."id" = ANY(v_batch_ids)
          ) src
          WHERE t."id" = src."id"
            AND t."lastVisibleActivityAt" IS DISTINCT FROM src."computedVisibleAt";
        END IF;

        v_batch_done := true;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected THEN
          IF v_attempts >= 3 THEN
            RAISE;
          END IF;
          v_batch_done := false;
      END;

      IF v_batch_done THEN
        COMMIT;
      ELSE
        ROLLBACK;
        PERFORM pg_sleep(0.2);
      END IF;
    END LOOP;

    v_next_cursor := v_cursor + v_batch_size;
  END LOOP;
END $$;
