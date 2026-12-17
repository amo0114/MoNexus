#!/usr/bin/env bash
set -euo pipefail
dir="$(mktemp -d)"
trap 'rm -f "$dir/fixture.sql.gz"; rmdir "$dir"' EXIT
gzip > "$dir/fixture.sql.gz" <<'SQL'
CREATE TABLE "User" (id integer PRIMARY KEY);
CREATE TABLE "PointAccount" ("userId" integer REFERENCES "User");
CREATE TABLE "PointLog" ("userId" integer REFERENCES "User");
CREATE TABLE "Order" (id integer PRIMARY KEY, "userId" integer REFERENCES "User");
CREATE TABLE "DeliveryRecord" ("orderId" integer REFERENCES "Order");
CREATE TABLE "StoredObject" (id integer PRIMARY KEY);
INSERT INTO "User" VALUES (1);
INSERT INTO "PointAccount" VALUES (1);
INSERT INTO "PointLog" VALUES (1);
INSERT INTO "Order" VALUES (1,1);
INSERT INTO "DeliveryRecord" VALUES (1);
INSERT INTO "StoredObject" VALUES (1);
SQL
unset RESTORE_TARGET_URL ALLOW_PRODUCTION_RESTORE PSQL_COMMAND
BACKUP="$dir/fixture.sql.gz" bash scripts/restore-check.sh
