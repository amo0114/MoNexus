-- Encrypted short-lived network risk-control snapshots for gated admin inspection.
-- Keeps RefreshToken.ip/userAgent NULL and SecurityEvent closed-vocabulary while
-- bounding raw network metadata retention to 30 days and excluding TABLE DATA from
-- portable backups.

CREATE TABLE "AuthNetworkSnapshot" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" INTEGER NOT NULL,
    "sessionId" UUID,
    "securityEventId" INTEGER,
    "source" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "ipVersion" INTEGER,
    "ipCorrelationHash" CHAR(64),
    "hashVersion" INTEGER NOT NULL DEFAULT 1,
    "ciphertext" BYTEA NOT NULL,
    "nonce" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AuthNetworkSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AuthNetworkSnapshot_source_target_check" CHECK (
        (
            "source" IN ('session_login', 'session_latest')
            AND "sessionId" IS NOT NULL
            AND "securityEventId" IS NULL
        )
        OR (
            "source" = 'security_event'
            AND "sessionId" IS NULL
            AND "securityEventId" IS NOT NULL
        )
    ),
    CONSTRAINT "AuthNetworkSnapshot_ipVersion_check" CHECK (
        "ipVersion" IS NULL OR "ipVersion" IN (4, 6)
    ),
    CONSTRAINT "AuthNetworkSnapshot_expiresAt_check" CHECK (
        "expiresAt" > "capturedAt"
    ),
    CONSTRAINT "AuthNetworkSnapshot_nonce_len_check" CHECK (
        octet_length("nonce") = 12
    ),
    CONSTRAINT "AuthNetworkSnapshot_authTag_len_check" CHECK (
        octet_length("authTag") = 16
    ),
    CONSTRAINT "AuthNetworkSnapshot_keyVersion_check" CHECK (
        "keyVersion" >= 1
    ),
    CONSTRAINT "AuthNetworkSnapshot_hashVersion_check" CHECK (
        "hashVersion" >= 1
    )
);

CREATE UNIQUE INDEX "AuthNetworkSnapshot_securityEventId_key"
    ON "AuthNetworkSnapshot"("securityEventId");

CREATE UNIQUE INDEX "AuthNetworkSnapshot_userId_sessionId_source_key"
    ON "AuthNetworkSnapshot"("userId", "sessionId", "source");

CREATE INDEX "AuthNetworkSnapshot_expiresAt_id_idx"
    ON "AuthNetworkSnapshot"("expiresAt", "id");

CREATE INDEX "AuthNetworkSnapshot_ipCorrelationHash_capturedAt_idx"
    ON "AuthNetworkSnapshot"("ipCorrelationHash", "capturedAt");

ALTER TABLE "AuthNetworkSnapshot"
    ADD CONSTRAINT "AuthNetworkSnapshot_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuthNetworkSnapshot"
    ADD CONSTRAINT "AuthNetworkSnapshot_securityEventId_fkey"
    FOREIGN KEY ("securityEventId") REFERENCES "SecurityEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
