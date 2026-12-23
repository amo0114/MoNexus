-- Backfill buyer-visible activity in a separate migration after instant DDL + sync trigger
-- and the SupportTicketMessage(ticketId, visibility, id DESC) index so AccessExclusiveLock
-- is NEVER held during backfill (RowExclusiveLock only, batched by id).
DO $$
DECLARE
  v_min_id integer;
  v_max_id integer;
  v_cursor integer;
  v_batch_size constant integer := 1000;
BEGIN
  SELECT MIN("id"), MAX("id") INTO v_min_id, v_max_id FROM public."SupportTicket";
  IF v_min_id IS NULL THEN
    RETURN;
  END IF;

  v_cursor := v_min_id;
  WHILE v_cursor <= v_max_id LOOP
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
      WHERE st."id" >= v_cursor
        AND st."id" < v_cursor + v_batch_size
    ) src
    WHERE t."id" = src."id"
      AND t."lastVisibleActivityAt" IS DISTINCT FROM src."computedVisibleAt";

    v_cursor := v_cursor + v_batch_size;
  END LOOP;
END $$;
