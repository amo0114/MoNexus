-- A previously registered static integration must never be reinterpreted as HTTP.
DO $$
DECLARE
  collisions text;
BEGIN
  SELECT string_agg(format('%s count=%s ids=%s', source, total, ids), '; ')
    INTO collisions
  FROM (
    SELECT source, count(*) AS total, (array_agg(id ORDER BY id))[1:25] AS ids
    FROM (
      SELECT 'Offer' AS source, "id" AS id FROM "Offer" WHERE left("externalIntegration", 5) = 'http_'
      UNION ALL
      SELECT 'Order', "id" FROM "Order" WHERE left("externalFulfillmentProvider", 5) = 'http_'
      UNION ALL
      SELECT 'FulfillmentJob', "id" FROM "FulfillmentJob" WHERE left("providerId", 5) = 'http_'
    ) candidates
    GROUP BY source
  ) grouped;
  IF collisions IS NOT NULL THEN
    RAISE EXCEPTION 'Reserved HTTP fulfillment provider prefix already in use: %', collisions;
  END IF;
END;
$$;

CREATE FUNCTION monexus_valid_http_input_keys(keys text[]) RETURNS boolean
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN cardinality(keys) = 0 THEN true
    WHEN array_ndims(keys) IS DISTINCT FROM 1 OR array_lower(keys, 1) IS DISTINCT FROM 1
      OR cardinality(keys) > 6 THEN false
    ELSE cardinality(keys) = (
      SELECT count(DISTINCT key COLLATE "C")
      FROM unnest(keys) AS key
      WHERE key COLLATE "C" ~ '^[A-Za-z][A-Za-z0-9_]{0,31}$'
    )
  END
$$;

ALTER TABLE "Offer"
  ADD COLUMN "externalInputKeys" text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT "Offer_http_input_keys_check" CHECK (
    monexus_valid_http_input_keys("externalInputKeys")
    AND (cardinality("externalInputKeys") = 0
      OR COALESCE("externalIntegration" COLLATE "C" ~ '^http_[a-z][a-z0-9_]{0,26}$', false))
  );

ALTER TABLE "FulfillmentJob"
  ADD COLUMN "configRevisionId" uuid,
  ADD COLUMN "protocolVersion" smallint,
  ADD COLUMN "remoteAcceptedAt" timestamp(3),
  ADD CONSTRAINT "FulfillmentJob_configRevisionId_fkey"
    FOREIGN KEY ("configRevisionId") REFERENCES "IntegrationConfigRevision"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "FulfillmentJob_http_revision_check" CHECK (
    CASE WHEN "providerId" COLLATE "C" ~ '^http_[a-z][a-z0-9_]{0,26}$'
      THEN "configRevisionId" IS NOT NULL AND "protocolVersion" IS NOT NULL AND "protocolVersion" = 1
      ELSE "configRevisionId" IS NULL AND "protocolVersion" IS NULL
    END
  ),
  ADD CONSTRAINT "FulfillmentJob_http_accepted_check" CHECK (
    "remoteAcceptedAt" IS NULL OR "providerId" COLLATE "C" ~ '^http_[a-z][a-z0-9_]{0,26}$'
  );

CREATE FUNCTION monexus_fulfillment_job_contract() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."remoteAcceptedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A new fulfillment job cannot already be accepted' USING ERRCODE = '23514';
    END IF;
    IF NEW."configRevisionId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "IntegrationConfigRevision" r WHERE r."id" = NEW."configRevisionId"
        AND r."key" = 'fulfillment:http:' || substring(NEW."providerId" FROM 6)
        AND r."settings"->'protocolVersion' = '1'::jsonb
    ) THEN
      RAISE EXCEPTION 'Invalid fulfillment job revision owner or protocol' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF ROW(OLD."orderId", OLD."providerId", OLD."operationKey", OLD."skuSnapshot",
           OLD."inputSnapshot", OLD."configRevisionId", OLD."protocolVersion")
       IS DISTINCT FROM
       ROW(NEW."orderId", NEW."providerId", NEW."operationKey", NEW."skuSnapshot",
           NEW."inputSnapshot", NEW."configRevisionId", NEW."protocolVersion")
       OR (OLD."remoteAcceptedAt" IS NOT NULL AND OLD."remoteAcceptedAt" IS DISTINCT FROM NEW."remoteAcceptedAt")
    THEN
      RAISE EXCEPTION 'Fulfillment job dispatch contract is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FulfillmentJob_contract"
  BEFORE INSERT OR UPDATE ON "FulfillmentJob"
  FOR EACH ROW EXECUTE FUNCTION monexus_fulfillment_job_contract();

ALTER TABLE "IntegrationConfig" ADD CONSTRAINT "IntegrationConfig_http_intake_check"
  CHECK ("key" COLLATE "C" !~ '^fulfillment:http:[a-z][a-z0-9_]{0,26}$'
    OR NOT "enabled" OR "activeRevisionId" IS NOT NULL);

CREATE FUNCTION monexus_http_integration_active_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."key" COLLATE "C" ~ '^fulfillment:http:[a-z][a-z0-9_]{0,26}$'
    AND NEW."activeRevisionId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "IntegrationConfigRevision" r WHERE r."id" = NEW."activeRevisionId"
        AND r."key" = NEW."key" AND r."settings"->'protocolVersion' = '1'::jsonb
    )
  THEN
    RAISE EXCEPTION 'Invalid active HTTP fulfillment revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "IntegrationConfig_http_revision_owner"
  BEFORE INSERT OR UPDATE OF "key", "activeRevisionId" ON "IntegrationConfig"
  FOR EACH ROW EXECUTE FUNCTION monexus_http_integration_active_owner();

CREATE FUNCTION monexus_http_integration_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."key" COLLATE "C" ~ '^fulfillment:http:[a-z][a-z0-9_]{0,26}$'
      OR NEW."key" COLLATE "C" ~ '^fulfillment:http:[a-z][a-z0-9_]{0,26}$')
    AND ROW(OLD."id", OLD."key", OLD."settings", OLD."paymentAccountId", OLD."createdBy", OLD."createdAt")
      IS DISTINCT FROM ROW(NEW."id", NEW."key", NEW."settings", NEW."paymentAccountId", NEW."createdBy", NEW."createdAt")
  THEN
    RAISE EXCEPTION 'HTTP fulfillment revision settings are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "IntegrationConfigRevision_http_immutable"
  BEFORE UPDATE ON "IntegrationConfigRevision"
  FOR EACH ROW EXECUTE FUNCTION monexus_http_integration_revision_immutable();

-- Core can arbitrate a generic job even when the optional task storage was
-- never installed. Branch before resolving the optional relation.
CREATE FUNCTION monexus_has_separate_fulfillment_task(order_id integer) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  found_task boolean;
BEGIN
  IF to_regclass('"FakaBridgeTask"') IS NULL THEN
    RETURN false;
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM "FakaBridgeTask" WHERE "orderId" = $1)'
    INTO found_task USING order_id;
  RETURN found_task;
END;
$$;
