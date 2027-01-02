-- Standalone non-blocking case-insensitive unique index on in-flight Emby username renames.
CREATE UNIQUE INDEX CONCURRENTLY "MediaPass_pendingRenameUsername_lower_key" ON "MediaPass"(LOWER("pendingRenameUsername")) WHERE "pendingRenameUsername" IS NOT NULL;
