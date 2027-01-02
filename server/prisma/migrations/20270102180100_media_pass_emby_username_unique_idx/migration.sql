-- Case-insensitive unique Emby username constraint across all MediaPass holders (zero-duplicate auto-gen & custom rename).
CREATE UNIQUE INDEX CONCURRENTLY "MediaPass_embyUsername_lower_key" ON "MediaPass"(LOWER("embyUsername")) WHERE "embyUsername" IS NOT NULL;
