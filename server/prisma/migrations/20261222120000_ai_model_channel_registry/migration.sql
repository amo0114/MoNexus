-- add-ai-model-channel-registry (PR 1): Per-channel trusted AI model capability registry.
-- Unique identity uses deterministic 64-char SHA-256 `channelKeyHash` of canonical
-- `[protocol, baseUrlNormalized, modelId]` to avoid PostgreSQL B-tree 2704-byte index limits
-- on long 2048-char base URLs while keeping exact plaintext columns for strict verification.

CREATE TABLE "AiModelChannelRegistry" (
  "id" SERIAL NOT NULL,
  "channelKeyHash" VARCHAR(64) NOT NULL,
  "protocol" VARCHAR(32) NOT NULL,
  "baseUrlNormalized" VARCHAR(2048) NOT NULL,
  "modelId" VARCHAR(200) NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
  "contextWindowTokens" INTEGER,
  "maxInputTokens" INTEGER,
  "maxOutputTokens" INTEGER,
  "sourceKind" VARCHAR(32),
  "evidenceNote" VARCHAR(500),
  "verifiedAt" TIMESTAMPTZ(3),
  "pendingRevision" INTEGER NOT NULL DEFAULT 0,
  "pendingCapabilities" JSONB,
  "pendingEvidence" JSONB,
  "probeStatus" VARCHAR(16) NOT NULL DEFAULT 'idle',
  "probeRevision" INTEGER NOT NULL DEFAULT 0,
  "probeRuntimeVersion" INTEGER,
  "probeLeaseUntil" TIMESTAMPTZ(3),
  "probeStartedAt" TIMESTAMPTZ(3),
  "probeFinishedAt" TIMESTAMPTZ(3),
  "probeErrorCode" VARCHAR(64),
  "probeInputTokens" INTEGER,
  "probeOutputTokens" INTEGER,
  "version" INTEGER NOT NULL DEFAULT 1,
  "capabilityRevision" INTEGER NOT NULL DEFAULT 0,
  "createdBy" INTEGER NOT NULL,
  "updatedBy" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AiModelChannelRegistry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AiModelChannelRegistry_protocol_check" CHECK ("protocol" IN ('openai_responses', 'openai_chat', 'anthropic_messages')),
  CONSTRAINT "AiModelChannelRegistry_status_check" CHECK ("status" IN ('pending', 'enabled', 'disabled')),
  CONSTRAINT "AiModelChannelRegistry_probeStatus_check" CHECK ("probeStatus" IN ('idle', 'running', 'passed', 'failed')),
  CONSTRAINT "AiModelChannelRegistry_contextWindowTokens_check" CHECK ("contextWindowTokens" IS NULL OR ("contextWindowTokens" >= 4096 AND "contextWindowTokens" <= 2000000)),
  CONSTRAINT "AiModelChannelRegistry_maxInputTokens_check" CHECK ("maxInputTokens" IS NULL OR ("maxInputTokens" >= 1024 AND "maxInputTokens" <= 2000000)),
  CONSTRAINT "AiModelChannelRegistry_maxOutputTokens_check" CHECK ("maxOutputTokens" IS NULL OR ("maxOutputTokens" >= 256 AND "maxOutputTokens" <= 1000000)),
  CONSTRAINT "AiModelChannelRegistry_input_lte_window_check" CHECK ("maxInputTokens" IS NULL OR "contextWindowTokens" IS NULL OR "maxInputTokens" <= "contextWindowTokens"),
  CONSTRAINT "AiModelChannelRegistry_output_lte_window_check" CHECK ("maxOutputTokens" IS NULL OR "contextWindowTokens" IS NULL OR "maxOutputTokens" <= "contextWindowTokens"),
  CONSTRAINT "AiModelChannelRegistry_enabled_requires_window_check" CHECK ("status" <> 'enabled' OR "contextWindowTokens" IS NOT NULL),
  CONSTRAINT "AiModelChannelRegistry_version_check" CHECK ("version" >= 1),
  CONSTRAINT "AiModelChannelRegistry_capabilityRevision_check" CHECK ("capabilityRevision" >= 0),
  CONSTRAINT "AiModelChannelRegistry_pendingRevision_check" CHECK ("pendingRevision" >= 0),
  CONSTRAINT "AiModelChannelRegistry_probeRevision_check" CHECK ("probeRevision" >= 0)
);

CREATE UNIQUE INDEX "AiModelChannelRegistry_channelKeyHash_key" ON "AiModelChannelRegistry"("channelKeyHash");
CREATE INDEX "AiModelChannelRegistry_status_updatedAt_idx" ON "AiModelChannelRegistry"("status", "updatedAt" DESC);
CREATE INDEX "AiModelChannelRegistry_protocol_modelId_idx" ON "AiModelChannelRegistry"("protocol", "modelId");
