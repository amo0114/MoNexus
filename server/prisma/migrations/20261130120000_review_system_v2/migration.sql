-- CreateEnum
CREATE TYPE "ReviewTagCode" AS ENUM ('fast_delivery', 'stable_use', 'as_described', 'responsive_support', 'good_value', 'unstable_experience', 'not_as_described', 'slow_response');

-- CreateEnum
CREATE TYPE "ReviewReportReason" AS ENUM ('secret_or_privacy', 'spam', 'abuse', 'false_or_irrelevant', 'other');

-- CreateEnum
CREATE TYPE "ReviewModerationReason" AS ENUM ('secret_or_privacy', 'spam_or_ad', 'abusive_or_harassment', 'false_or_irrelevant', 'policy_violation', 'mistake_or_appeal', 'legacy_unspecified');

-- CreateEnum
CREATE TYPE "ReviewTarget" AS ENUM ('review', 'follow_up', 'merchant_reply');

-- CreateEnum
CREATE TYPE "ReviewReportStatus" AS ENUM ('pending', 'dismissed', 'actioned');

-- CreateEnum
CREATE TYPE "ReviewModerationActionKind" AS ENUM ('hide', 'restore');

-- CreateEnum
CREATE TYPE "ReviewRateLimitScope" AS ENUM ('text', 'report', 'vote');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "ratingSum" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "contentVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "helpfulCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "isAnonymous" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "moderatedAt" TIMESTAMP(3),
ADD COLUMN     "moderationReasonCode" "ReviewModerationReason",
ADD COLUMN     "tagCodes" "ReviewTagCode"[] DEFAULT ARRAY[]::"ReviewTagCode"[],
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ReviewFollowUp" (
    "reviewId" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'visible',
    "contentVersion" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "moderationReasonCode" "ReviewModerationReason",
    "moderatedAt" TIMESTAMP(3),

    CONSTRAINT "ReviewFollowUp_pkey" PRIMARY KEY ("reviewId")
);

-- CreateTable
CREATE TABLE "ReviewMerchantReply" (
    "reviewId" INTEGER NOT NULL,
    "merchantId" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'visible',
    "editableUntil" TIMESTAMP(3) NOT NULL,
    "editedAt" TIMESTAMP(3),
    "contentVersion" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "moderationReasonCode" "ReviewModerationReason",
    "moderatedAt" TIMESTAMP(3),

    CONSTRAINT "ReviewMerchantReply_pkey" PRIMARY KEY ("reviewId")
);

-- CreateTable
CREATE TABLE "ReviewHelpfulVote" (
    "reviewId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewHelpfulVote_pkey" PRIMARY KEY ("reviewId","userId")
);

-- CreateTable
CREATE TABLE "ReviewReport" (
    "id" SERIAL NOT NULL,
    "reviewId" INTEGER NOT NULL,
    "reporterUserId" INTEGER NOT NULL,
    "target" "ReviewTarget" NOT NULL,
    "targetContentVersion" INTEGER NOT NULL,
    "reasonCode" "ReviewReportReason" NOT NULL,
    "note" TEXT,
    "status" "ReviewReportStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedByUserId" INTEGER,
    "resolvedAt" TIMESTAMP(3),
    "resolutionReasonCode" "ReviewModerationReason",
    "moderationActionId" INTEGER,

    CONSTRAINT "ReviewReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewModerationAction" (
    "id" SERIAL NOT NULL,
    "reviewId" INTEGER NOT NULL,
    "target" "ReviewTarget" NOT NULL,
    "targetContentVersion" INTEGER NOT NULL,
    "fromVersion" INTEGER NOT NULL,
    "toVersion" INTEGER NOT NULL,
    "action" "ReviewModerationActionKind" NOT NULL,
    "reasonCode" "ReviewModerationReason" NOT NULL,
    "note" TEXT,
    "actorUserId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewModerationAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewRateLimitBucket" (
    "userId" INTEGER NOT NULL,
    "scope" "ReviewRateLimitScope" NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "used" INTEGER NOT NULL,

    CONSTRAINT "ReviewRateLimitBucket_pkey" PRIMARY KEY ("userId","scope")
);

-- CreateIndex
CREATE INDEX "ReviewReport_reviewId_status_createdAt_id_idx" ON "ReviewReport"("reviewId", "status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewReport_reviewId_target_targetContentVersion_reporterU_key" ON "ReviewReport"("reviewId", "target", "targetContentVersion", "reporterUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewModerationAction_reviewId_target_toVersion_key" ON "ReviewModerationAction"("reviewId", "target", "toVersion");

-- AddForeignKey
ALTER TABLE "ReviewFollowUp" ADD CONSTRAINT "ReviewFollowUp_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewMerchantReply" ADD CONSTRAINT "ReviewMerchantReply_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewMerchantReply" ADD CONSTRAINT "ReviewMerchantReply_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_reporterUserId_fkey" FOREIGN KEY ("reporterUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_resolvedByUserId_fkey" FOREIGN KEY ("resolvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_moderationActionId_fkey" FOREIGN KEY ("moderationActionId") REFERENCES "ReviewModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewModerationAction" ADD CONSTRAINT "ReviewModerationAction_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewModerationAction" ADD CONSTRAINT "ReviewModerationAction_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRateLimitBucket" ADD CONSTRAINT "ReviewRateLimitBucket_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Keep legacy removals auditable without inventing an action timestamp.
UPDATE "Review"
SET "moderationReasonCode" = 'legacy_unspecified'
WHERE "status" = 'removed' AND "moderationReasonCode" IS NULL;

WITH ratings AS (
    SELECT "productId", count(*)::integer AS count, sum(rating) AS sum
    FROM "Review"
    WHERE status = 'visible'
    GROUP BY "productId"
), totals AS (
    SELECT p.id, coalesce(r.count, 0) AS count, coalesce(r.sum, 0) AS sum,
           coalesce(round(r.sum::numeric / r.count, 1), 0) AS avg
    FROM "Product" p LEFT JOIN ratings r ON r."productId" = p.id
)
UPDATE "Product" p
SET "ratingCount" = t.count, "ratingSum" = t.sum, "ratingAvg" = t.avg
FROM totals t
WHERE p.id = t.id
AND (p."ratingCount", p."ratingSum", p."ratingAvg") IS DISTINCT FROM (t.count, t.sum, t.avg);

ALTER TABLE "Product" ADD CONSTRAINT "Product_ratingSum_nonnegative" CHECK ("ratingSum" >= 0);

ALTER TABLE "Review"
    ADD CONSTRAINT "Review_rating_range" CHECK (rating BETWEEN 1 AND 5),
    ADD CONSTRAINT "Review_helpfulCount_nonnegative" CHECK ("helpfulCount" >= 0),
    ADD CONSTRAINT "Review_versions_valid" CHECK (version >= "contentVersion" AND "contentVersion" >= 1),
    ADD CONSTRAINT "Review_moderation_state" CHECK (
        (status = 'removed' AND "moderationReasonCode" IS NOT NULL)
        OR (status = 'visible' AND "moderationReasonCode" IS NULL AND "moderatedAt" IS NULL)
    ),
    ALTER COLUMN "tagCodes" SET NOT NULL,
    ADD CONSTRAINT "Review_tags_valid" CHECK (
        cardinality("tagCodes") <= 3
        AND coalesce(array_ndims("tagCodes"), 1) = 1
        AND coalesce(array_lower("tagCodes", 1), 1) = 1
        AND array_position("tagCodes", NULL) IS NULL
        AND ("tagCodes"[1] <> "tagCodes"[2] OR cardinality("tagCodes") < 2)
        AND ("tagCodes"[1] <> "tagCodes"[3] OR cardinality("tagCodes") < 3)
        AND ("tagCodes"[2] <> "tagCodes"[3] OR cardinality("tagCodes") < 3)
    );

ALTER TABLE "ReviewFollowUp"
    ADD CONSTRAINT "ReviewFollowUp_text_valid" CHECK (text ~ '[^[:space:]]' AND char_length(text) <= 500),
    ADD CONSTRAINT "ReviewFollowUp_versions_valid" CHECK (version >= "contentVersion" AND "contentVersion" >= 1),
    ADD CONSTRAINT "ReviewFollowUp_moderation_state" CHECK (
        (status = 'removed' AND "moderationReasonCode" IS NOT NULL)
        OR (status = 'visible' AND "moderationReasonCode" IS NULL AND "moderatedAt" IS NULL)
    );

ALTER TABLE "ReviewMerchantReply"
    ADD CONSTRAINT "ReviewMerchantReply_text_valid" CHECK (text ~ '[^[:space:]]' AND char_length(text) <= 500),
    ADD CONSTRAINT "ReviewMerchantReply_versions_valid" CHECK (version >= "contentVersion" AND "contentVersion" >= 1),
    ADD CONSTRAINT "ReviewMerchantReply_moderation_state" CHECK (
        (status = 'removed' AND "moderationReasonCode" IS NOT NULL)
        OR (status = 'visible' AND "moderationReasonCode" IS NULL AND "moderatedAt" IS NULL)
    );

ALTER TABLE "ReviewReport"
    ADD CONSTRAINT "ReviewReport_resolution_state" CHECK (
        (status = 'pending' AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL
            AND "resolutionReasonCode" IS NULL AND "moderationActionId" IS NULL)
        OR (status IN ('dismissed', 'actioned') AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL
            AND "resolutionReasonCode" IS NOT NULL AND (status = 'actioned') = ("moderationActionId" IS NOT NULL))
    );

ALTER TABLE "ReviewModerationAction"
    ADD CONSTRAINT "ReviewModerationAction_version_step" CHECK ("toVersion" = "fromVersion" + 1);

CREATE INDEX "ReviewReport_pending_createdAt_id_idx"
ON "ReviewReport" ("createdAt", id) WHERE status = 'pending';
