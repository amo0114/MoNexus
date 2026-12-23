-- AlterTable: instant metadata-only column addition with explicit UTC default
-- so legacy pre-promote or rolled-back inserts on non-UTC PG sessions store UTC TIMESTAMP(3).
ALTER TABLE "SupportTicket"
ADD COLUMN "lastVisibleActivityAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text);

-- Compatibility trigger: keeps lastVisibleActivityAt advancing on public messages/events
-- written by legacy pre-promote or rolled-back instances without ever bumping it for
-- merchant_internal/internal notes or admin triage mutations.
CREATE OR REPLACE FUNCTION public.support_ticket_message_sync_last_visible_activity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."visibility" = 'public' THEN
    UPDATE public."SupportTicket"
    SET "lastVisibleActivityAt" = GREATEST("lastVisibleActivityAt", NEW."createdAt")
    WHERE "id" = NEW."ticketId"
      AND "lastVisibleActivityAt" < NEW."createdAt";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_last_visible_activity_trg" ON public."SupportTicketMessage";
CREATE TRIGGER "SupportTicketMessage_sync_last_visible_activity_trg"
AFTER INSERT ON public."SupportTicketMessage"
FOR EACH ROW
EXECUTE FUNCTION public.support_ticket_message_sync_last_visible_activity();
