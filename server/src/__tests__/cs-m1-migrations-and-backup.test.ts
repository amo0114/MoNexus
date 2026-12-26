import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import pathMod from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import {
  archiveIncludesCustomerServiceTables,
  legacyTargetOnlyDropPrefix,
  restoreDatabase,
} from '../modules/portable-backups/service.js'
import { createTestMerchant, createTestUser } from './helpers.js'

const execFileAsync = promisify(execFile)

describe('M1 migrations, DB CHECK constraints and pre-M1 portable backup restore', () => {
  it('enforces P1-01 rolling-deploy legacy system-event INSERT trigger and P1-02 NULL-safe refund/outage CHECK constraints', async () => {
    const { user: admin } = await createTestUser('m1-chk-admin@test.local', 'pass123', 'admin')
    const { user: owner, merchant } = await createTestMerchant('m1-chk-owner@test.local', 'pass123', {
      status: 'active',
      name: '约束校验店铺',
    })
    const { user: buyer } = await createTestUser('m1-chk-buyer@test.local', 'pass123', 'user')

    // P1-01: Legacy pre-M1 SQL omitting `senderType` on system events succeeds via trigger and stores 'system'.
    const ticket = await prisma.supportTicket.create({
      data: {
        ticketNo: 'MNTK20261219-LEGACY000001',
        channel: 'platform',
        requesterUserId: buyer.id,
        requesterRole: 'user',
        category: 'other',
        subject: 'Rolling deploy compatibility',
        firstResponseDueAt: new Date(Date.now() + 86400_000),
        lastActivityAt: new Date(),
        requestKey: `rk-${randomUUID()}`,
        requestHash: 'a'.repeat(64),
      },
    })

    const [legacyInserted] = await prisma.$queryRaw<Array<{ id: number; senderType: string }>>`
      INSERT INTO "SupportTicketMessage" ("ticketId", "authorRole", "kind", "visibility", "body", "eventCode")
      VALUES (${ticket.id}, 'system', 'event', 'public', 'legacy pre-M1 event', 'order_disputed')
      RETURNING "id", "senderType"
    `
    expect(legacyInserted.senderType).toBe('system')

    // Invalid combinations are still strictly rejected by SupportTicketMessage_senderType_consistency_check.
    await expect(
      prisma.$executeRaw`
        INSERT INTO "SupportTicketMessage" ("ticketId", "authorRole", "senderType", "kind", "visibility", "body", "eventCode")
        VALUES (${ticket.id}, 'system', 'ai', 'event', 'public', 'bad ai event', 'bad_event')
      `,
    ).rejects.toThrow(/SupportTicketMessage_senderType_consistency_check/)

    await expect(
      prisma.$executeRaw`
        INSERT INTO "SupportTicketMessage" ("ticketId", "authorUserId", "authorRole", "senderType", "kind", "visibility", "body", "eventCode")
        VALUES (${ticket.id}, ${buyer.id}, 'user', 'human', 'event', 'public', 'bad user event', 'bad_event')
      `,
    ).rejects.toThrow(/SupportTicketMessage_senderType_consistency_check/)

    // P1-02: NULL-safe CustomerServicePurchaseOrder_adjustment_check verification.
    const plan = await prisma.customerServicePlan.create({
      data: {
        code: `CHK_${randomUUID().slice(0, 8).toUpperCase()}`,
        label: '约束测试套餐',
        planType: 'paid',
        durationDays: 30,
        includedReplies: 50,
        pricePoints: 100,
        createdByUserId: admin.id,
        updatedByUserId: admin.id,
      },
    })
    const chargeLog = await prisma.pointLog.create({
      data: { userId: owner.id, type: 'out', amount: 100, balanceAfter: 900, reason: '购买客服测试' },
    })
    const refundLog = await prisma.pointLog.create({
      data: { userId: owner.id, type: 'in', amount: 100, balanceAfter: 1000, reason: '退款测试' },
    })

    const basePo = (suffix: string) => ({
      orderNo: `MNCS20261219-CHK${suffix}`,
      merchantId: merchant.id,
      buyerUserId: owner.id,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: 'paid',
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: 50,
      pricePointsSnapshot: 100,
      idempotencyKey: `po-${suffix}-${randomUUID()}`,
      requestPayloadHash: 'b'.repeat(64),
      chargePointLogId: chargeLog.id,
      chargedPoints: 100,
    })

    // Full refund with adjustmentRevokedEntitlement = NULL -> MUST FAIL (NULL bypass closed).
    await expect(
      prisma.customerServicePurchaseOrder.create({
        data: {
          ...basePo('000001'),
          status: 'refunded_full',
          refundedPoints: 100,
          refundPointLogId: refundLog.id,
          adjustmentReasonCategory: 'merchant_cancel',
          adjustmentRevokedEntitlement: null,
        },
      }),
    ).rejects.toThrow(/CustomerServicePurchaseOrder_adjustment_check/)

    // Full refund with adjustmentRevokedEntitlement = false -> MUST FAIL.
    await expect(
      prisma.customerServicePurchaseOrder.create({
        data: {
          ...basePo('000002'),
          status: 'refunded_full',
          refundedPoints: 100,
          refundPointLogId: refundLog.id,
          adjustmentReasonCategory: 'merchant_cancel',
          adjustmentRevokedEntitlement: false,
        },
      }),
    ).rejects.toThrow(/CustomerServicePurchaseOrder_adjustment_check/)

    // adjustmentReasonCategory = NULL with adjustmentOutageEventId != NULL -> MUST FAIL (NULL bypass closed).
    await expect(
      prisma.customerServicePurchaseOrder.create({
        data: {
          ...basePo('000003'),
          status: 'completed',
          refundedPoints: 0,
          adjustmentReasonCategory: null,
          adjustmentOutageEventId: 'OUTAGE-20261219-1',
        },
      }),
    ).rejects.toThrow(/CustomerServicePurchaseOrder_adjustment_check/)

    // adjustmentReasonCategory = 'outage_refund' with adjustmentOutageEventId = NULL -> MUST FAIL.
    await expect(
      prisma.customerServicePurchaseOrder.create({
        data: {
          ...basePo('000004'),
          status: 'completed',
          refundedPoints: 0,
          adjustmentReasonCategory: 'outage_refund',
          adjustmentOutageEventId: null,
        },
      }),
    ).rejects.toThrow(/CustomerServicePurchaseOrder_adjustment_check/)

    // adjustmentReasonCategory = 'merchant_cancel' with adjustmentOutageEventId != NULL -> MUST FAIL.
    await expect(
      prisma.customerServicePurchaseOrder.create({
        data: {
          ...basePo('000005'),
          status: 'completed',
          refundedPoints: 0,
          adjustmentReasonCategory: 'merchant_cancel',
          adjustmentOutageEventId: 'OUTAGE-20261219-2',
        },
      }),
    ).rejects.toThrow(/CustomerServicePurchaseOrder_adjustment_check/)

    // Valid full outage refund (revoked=true + category='outage_refund' + outageEventId present) -> SUCCEEDS.
    const validFull = await prisma.customerServicePurchaseOrder.create({
      data: {
        ...basePo('000006'),
        status: 'refunded_full',
        refundedPoints: 100,
        refundPointLogId: refundLog.id,
        adjustmentReasonCategory: 'outage_refund',
        adjustmentOutageEventId: 'OUTAGE-20261219-3',
        adjustmentRevokedEntitlement: true,
      },
    })
    expect(validFull.adjustmentRevokedEntitlement).toBe(true)
  })

  it('restores a pre-M1 portable backup onto an M1-migrated DB cleanly (direct + v3) and rolls back atomically on error (P1-03)', async () => {
    const emptyPrefix = legacyTargetOnlyDropPrefix('1; 1 1 TABLE public AuthNetworkSnapshot owner\n')
    expect(emptyPrefix).toContain('DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();')
    expect(emptyPrefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();')
    expect(emptyPrefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();')
    expect(emptyPrefix).toContain('DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey"')
    expect(emptyPrefix).toContain('DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";')
    expect(emptyPrefix).toContain('DROP TABLE IF EXISTS public."MerchantCsDutyState";')
    expect(emptyPrefix).toContain('DROP CONSTRAINT IF EXISTS "SupportTicketMessage_aiTaskId_fkey"')
    expect(emptyPrefix).toContain('DROP TABLE IF EXISTS public."CustomerServicePlan";')
    expect(emptyPrefix).toContain('DROP TABLE IF EXISTS public."AiModelChannelRegistry";')
    expect(emptyPrefix).toContain('DROP TABLE IF EXISTS public."ConversationReceiptState";')
    expect(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."PreSalesContextSwitchReceipt";'))
      .toBeLessThan(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."PreSalesMessage";'))
    expect(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."CustomerServiceQuotaLedger";'))
      .toBeLessThan(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."CustomerServiceOutageCompensation";'))
    expect(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."MerchantCsConfig";'))
      .toBeLessThan(emptyPrefix.indexOf('DROP TABLE IF EXISTS public."MerchantCsKnowledgeVersion";'))

    const baseUrl = new URL(process.env.DATABASE_URL!)
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
    const srcDb = `monexus_test_cs_src_${suffix}`
    const dstDb = `monexus_test_cs_dst_${suffix}`
    const makeDbUrl = (dbName: string, includePass: boolean) => {
      const next = new URL(baseUrl.toString())
      next.pathname = `/${dbName}`
      next.searchParams.delete('schema')
      if (!includePass) next.password = ''
      return next.toString()
    }
    const pgEnv = { ...process.env, ...(baseUrl.password ? { PGPASSWORD: decodeURIComponent(baseUrl.password) } : {}) }
    const adminUrlNoPass = makeDbUrl('postgres', false)
    const srcUrlNoPass = makeDbUrl(srcDb, false)
    const dstUrlNoPass = makeDbUrl(dstDb, false)
    const dstUrl = makeDbUrl(dstDb, true)
    const tmpDir = await fsp.mkdtemp(pathMod.join(os.tmpdir(), 'monexus-cs-backup-'))
    const psqlScalar = async (dbUrl: string, sql: string) =>
      (await execFileAsync('psql', ['-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '--dbname', dbUrl, '-c', sql], { env: pgEnv })).stdout.trim()

    try {
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${srcDb}"`], { env: pgEnv })
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${dstDb}"`], { env: pgEnv })

      const baseSchemaSql = pathMod.join(tmpDir, 'schema.sql')
      const baseMigrationsSql = pathMod.join(tmpDir, 'migrations.sql')
      const testDbNoPass = makeDbUrl(baseUrl.pathname.replace(/^\//, ''), false)
      await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '--file', baseSchemaSql, '--dbname', testDbNoPass], { env: pgEnv })
      await execFileAsync('pg_dump', ['--data-only', '--no-owner', '--no-privileges', '--table=public."_prisma_migrations"', '--file', baseMigrationsSql, '--dbname', testDbNoPass], { env: pgEnv })
      for (const db of [srcUrlNoPass, dstUrlNoPass]) {
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseSchemaSql], { env: pgEnv })
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseMigrationsSql], { env: pgEnv })
      }

      // Roll srcDb back to exact pre-M1 state (strip Multi-CS P1 + all 15 CS tables, reverse FKs, triggers, functions, and migrations).
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', srcUrlNoPass, '-c', `
        DROP TRIGGER IF EXISTS "MerchantCsPolicyAudit_immutable_trg" ON public."MerchantCsPolicyAudit";
        DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();
        DROP TRIGGER IF EXISTS "PreSalesConversation_sync_last_handled_trg" ON public."PreSalesConversation";
        DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();
        DROP TRIGGER IF EXISTS "SupportTicket_sync_last_handled_trg" ON public."SupportTicket";
        DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();
        DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";
        DROP TABLE IF EXISTS public."MerchantCsDutyState";
        ALTER TABLE public."SupportTicketMessage"
          DROP CONSTRAINT IF EXISTS "SupportTicketMessage_aiTaskId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicketMessage_knowledgeVersionId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicketMessage_senderType_consistency_check",
          DROP COLUMN IF EXISTS "senderType",
          DROP COLUMN IF EXISTS "aiDisclosureVersion",
          DROP COLUMN IF EXISTS "aiTaskId",
          DROP COLUMN IF EXISTS "knowledgeVersionId",
          DROP COLUMN IF EXISTS "citedKnowledgeItemIds",
          DROP COLUMN IF EXISTS "aiGenerationId";
        DROP INDEX IF EXISTS public."SupportTicketMessage_ticketId_visibility_id_idx";
        DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_last_visible_activity_trg" ON public."SupportTicketMessage";
        DROP FUNCTION IF EXISTS public.support_ticket_message_sync_last_visible_activity();
        DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_sender_type_trg" ON public."SupportTicketMessage";
        DROP FUNCTION IF EXISTS public.support_ticket_message_sync_sender_type();
        ALTER TABLE public."SupportTicket"
          DROP CONSTRAINT IF EXISTS "SupportTicket_claimedByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledStaffId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_receptionStatus_check",
          DROP COLUMN IF EXISTS "lastVisibleActivityAt",
          DROP COLUMN IF EXISTS "receptionStatus",
          DROP COLUMN IF EXISTS "claimedByUserId",
          DROP COLUMN IF EXISTS "claimedAt",
          DROP COLUMN IF EXISTS "claimExpiresAt",
          DROP COLUMN IF EXISTS "assigneeStaffId",
          DROP COLUMN IF EXISTS "assignmentEpoch",
          DROP COLUMN IF EXISTS "lastHandledByUserId",
          DROP COLUMN IF EXISTS "lastHandledStaffId",
          DROP COLUMN IF EXISTS "claimEpoch",
          DROP COLUMN IF EXISTS "latestBuyerMessageId",
          DROP COLUMN IF EXISTS "buyerMessageEpoch",
          DROP COLUMN IF EXISTS "clarifyCountTotal",
          DROP COLUMN IF EXISTS "clarifyConsecutive";
        DROP INDEX IF EXISTS public."SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx";
        DROP INDEX IF EXISTS public."SupportTicket_requester_channel_visible_id_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_lastHandledByUserId_status_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_claimedByUserId_active_idx";
        ALTER TABLE public."AiGeneration"
          DROP CONSTRAINT IF EXISTS "AiGeneration_merchantId_fkey",
          DROP COLUMN IF EXISTS "merchantId";
        ALTER TABLE public."AiRuntimeConfig"
          DROP CONSTRAINT IF EXISTS "AiRuntimeConfig_flags",
          DROP CONSTRAINT IF EXISTS "AiRuntimeConfig_customerServiceAiReasoningMode_check",
          DROP CONSTRAINT IF EXISTS "AiRuntimeConfig_customerServiceAiAudience_check",
          DROP COLUMN IF EXISTS "customerServiceAiEnabled",
          DROP COLUMN IF EXISTS "customerServiceAiReasoningMode",
          DROP COLUMN IF EXISTS "customerServiceAiAudience";
        ALTER TABLE public."AiRuntimeConfig"
          ADD CONSTRAINT "AiRuntimeConfig_flags" CHECK ((NOT "productCopilotEnabled" OR "enabled") AND (NOT "merchantAgentEnabled" OR "enabled"));
        ALTER TABLE public."Merchant" DROP COLUMN IF EXISTS "customerServiceAiPilot";
        DROP TABLE public."PreSalesContextSwitchReceipt";
        DROP TABLE public."PreSalesMessage";
        DROP TABLE public."CustomerServiceQuotaLedger";
        DROP TABLE public."CustomerServiceOutageCompensation";
        DROP TABLE public."CustomerServiceAiTask";
        DROP TABLE public."PreSalesConversation";
        DROP TABLE public."ConversationReceiptState";
        DROP TABLE public."ConversationReadState";
        DROP TABLE public."CustomerServiceEntitlement";
        DROP TABLE public."CustomerServicePurchaseOrder";
        DROP TABLE public."CustomerServicePeriodGroup";
        DROP TABLE public."CustomerServicePlan";
        DROP TABLE public."MerchantCsConfig";
        DROP TABLE public."MerchantCsKnowledgeVersion";
        DROP TABLE public."MerchantCsPreviewPass";
        DROP TABLE public."CustomerServiceAiCircuitState";
        DROP TABLE public."AiModelChannelRegistry";
        DELETE FROM public."_prisma_migrations" WHERE migration_name >= '20261219110000_paid_customer_service_v1';
        INSERT INTO public."User" (email, password, nickname, role, status, "emailVerified", "updatedAt")
        VALUES ('pre-m1-backup@test.local', 'hash-placeholder', 'PreM1User', 'admin', 'active', NOW(), NOW());
      `], { env: pgEnv })

      const preM1Dump = pathMod.join(tmpDir, 'pre-m1.dump')
      await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', preM1Dump, '--dbname', srcUrlNoPass], { env: pgEnv })
      const preToc = (await execFileAsync('pg_restore', ['--list', preM1Dump], { env: pgEnv })).stdout
      expect(archiveIncludesCustomerServiceTables(preToc)).toBe(false)

      // Path 1: direct restore (`videoObjects = undefined`) onto full P1 target DB -> P1 functions removed, then migrate deploy rebuilds cleanly.
      await restoreDatabase(preM1Dump, undefined, { databaseUrl: dstUrl })
      expect(await psqlScalar(dstUrlNoPass, `SELECT email FROM public."User" WHERE email = 'pre-m1-backup@test.local'`)).toBe('pre-m1-backup@test.local')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_policy_audit_immutable()') IS NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_presales_last_handled()') IS NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_support_ticket_last_handled()') IS NULL`)).toBe('t')
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."CustomerServicePlan"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."PreSalesConversation"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."AiModelChannelRegistry"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."ConversationReceiptState"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."MerchantCsPolicyAudit"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."MerchantCsDutyState"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_policy_audit_immutable()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_presales_last_handled()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_support_ticket_last_handled()') IS NOT NULL`)).toBe('t')

      // Path 2: v3 SQL restore (`videoObjects = []`) onto M1-migrated target DB + post-restore migrate deploy.
      await restoreDatabase(preM1Dump, [], { databaseUrl: dstUrl })
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."CustomerServiceAiTask"') IS NOT NULL`)).toBe('t')

      // Path 3: Atomic rollback on mid-transaction restore failure preserves target-DB CS canary row intact.
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', dstUrlNoPass, '-c', `
        INSERT INTO public."CustomerServicePlan" (code, label, "planType", "durationDays", "includedReplies", "pricePoints", "createdByUserId", "updatedByUserId", "updatedAt")
        SELECT 'CANARY_PLAN', 'Canary', 'paid', 30, 100, 100, id, id, NOW()
        FROM public."User" WHERE email = 'pre-m1-backup@test.local';
      `], { env: pgEnv })
      await expect(
        restoreDatabase(preM1Dump, [{
          storedObjectId: 999999,
          key: 'product-videos/v1/11111111-1111-4111-8111-111111111111/video.mp4',
          archivePath: `video-objects/${'a'.repeat(64)}`,
          mimeType: 'video/mp4',
          size: 123,
          sha256: 'b'.repeat(64),
        }], { databaseUrl: dstUrl }),
      ).rejects.toThrow()
      expect(await psqlScalar(dstUrlNoPass, `SELECT code FROM public."CustomerServicePlan" WHERE code = 'CANARY_PLAN'`)).toBe('CANARY_PLAN')
    } finally {
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${srcDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${dstDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  }, 240_000)

  it('restores an M1-migrated backup missing only ConversationReceiptState cleanly without running the full pre-M1 drop preamble (P3-02)', async () => {
    const baseUrl = new URL(process.env.DATABASE_URL!)
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
    const srcDb = `monexus_test_rr_src_${suffix}`
    const dstDb = `monexus_test_rr_dst_${suffix}`
    const makeDbUrl = (dbName: string, includePass: boolean) => {
      const next = new URL(baseUrl.toString())
      next.pathname = `/${dbName}`
      next.searchParams.delete('schema')
      if (!includePass) next.password = ''
      return next.toString()
    }
    const pgEnv = { ...process.env, ...(baseUrl.password ? { PGPASSWORD: decodeURIComponent(baseUrl.password) } : {}) }
    const adminUrlNoPass = makeDbUrl('postgres', false)
    const srcUrlNoPass = makeDbUrl(srcDb, false)
    const dstUrlNoPass = makeDbUrl(dstDb, false)
    const dstUrl = makeDbUrl(dstDb, true)
    const tmpDir = await fsp.mkdtemp(pathMod.join(os.tmpdir(), 'monexus-rr-backup-'))
    const psqlScalar = async (dbUrl: string, sql: string) =>
      (await execFileAsync('psql', ['-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '--dbname', dbUrl, '-c', sql], { env: pgEnv })).stdout.trim()

    try {
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${srcDb}"`], { env: pgEnv })
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${dstDb}"`], { env: pgEnv })

      const baseSchemaSql = pathMod.join(tmpDir, 'schema.sql')
      const baseMigrationsSql = pathMod.join(tmpDir, 'migrations.sql')
      const testDbNoPass = makeDbUrl(baseUrl.pathname.replace(/^\//, ''), false)
      await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '--file', baseSchemaSql, '--dbname', testDbNoPass], { env: pgEnv })
      await execFileAsync('pg_dump', ['--data-only', '--no-owner', '--no-privileges', '--table=public."_prisma_migrations"', '--file', baseMigrationsSql, '--dbname', testDbNoPass], { env: pgEnv })
      for (const db of [srcUrlNoPass, dstUrlNoPass]) {
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseSchemaSql], { env: pgEnv })
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseMigrationsSql], { env: pgEnv })
      }

      // Keep ALL M1 tables intact; remove post-M1 PR1/PR2/PR4 AND Multi-CS P1 objects + their migration rows.
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', srcUrlNoPass, '-c', `
        DROP TRIGGER IF EXISTS "MerchantCsPolicyAudit_immutable_trg" ON public."MerchantCsPolicyAudit";
        DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();
        DROP TRIGGER IF EXISTS "PreSalesConversation_sync_last_handled_trg" ON public."PreSalesConversation";
        DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();
        DROP TRIGGER IF EXISTS "SupportTicket_sync_last_handled_trg" ON public."SupportTicket";
        DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();
        DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";
        DROP TABLE IF EXISTS public."MerchantCsDutyState";
        DROP INDEX IF EXISTS public."PreSalesConversation_merchantId_lastHandledByUserId_status_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_lastHandledByUserId_status_idx";
        DROP INDEX IF EXISTS public."PreSalesConversation_merchantId_claimedByUserId_active_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_claimedByUserId_active_idx";
        ALTER TABLE public."PreSalesConversation"
          DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledStaffId_fkey",
          DROP COLUMN IF EXISTS "lastHandledByUserId",
          DROP COLUMN IF EXISTS "lastHandledStaffId",
          DROP COLUMN IF EXISTS "claimEpoch";
        ALTER TABLE public."SupportTicket"
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledStaffId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey",
          DROP COLUMN IF EXISTS "assigneeStaffId",
          DROP COLUMN IF EXISTS "assignmentEpoch",
          DROP COLUMN IF EXISTS "lastHandledByUserId",
          DROP COLUMN IF EXISTS "lastHandledStaffId",
          DROP COLUMN IF EXISTS "claimEpoch";
        ALTER TABLE public."MerchantCsConfig"
          DROP CONSTRAINT IF EXISTS "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey",
          DROP COLUMN IF EXISTS "staffSharedReadEnabled",
          DROP COLUMN IF EXISTS "staffSharedReadUpdatedAt",
          DROP COLUMN IF EXISTS "staffSharedReadUpdatedByUserId";
        DROP TABLE public."ConversationReceiptState";
        DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_last_visible_activity_trg" ON public."SupportTicketMessage";
        DROP FUNCTION IF EXISTS public.support_ticket_message_sync_last_visible_activity();
        DROP INDEX IF EXISTS public."SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx";
        DROP INDEX IF EXISTS public."SupportTicket_requester_channel_visible_id_idx";
        DROP INDEX IF EXISTS public."SupportTicketMessage_ticketId_visibility_id_idx";
        DROP INDEX IF EXISTS public."PreSalesConversation_buyerUserId_lastActivityAt_id_idx";
        DROP INDEX IF EXISTS public."PreSalesConversation_buyer_status_activity_id_idx";
        ALTER TABLE public."SupportTicket" DROP COLUMN IF EXISTS "lastVisibleActivityAt";
        DELETE FROM public."_prisma_migrations" WHERE migration_name >= '20261223120000_add_conversation_receipt_state';
        INSERT INTO public."User" (email, password, nickname, role, status, "emailVerified", "updatedAt")
        VALUES ('m1-pre-receipt-backup@test.local', 'hash-placeholder', 'M1PreReceipt', 'admin', 'active', NOW(), NOW());
      `], { env: pgEnv })

      const m1Dump = pathMod.join(tmpDir, 'm1-pre-receipt.dump')
      await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', m1Dump, '--dbname', srcUrlNoPass], { env: pgEnv })
      const m1Toc = (await execFileAsync('pg_restore', ['--list', m1Dump], { env: pgEnv })).stdout
      expect(archiveIncludesCustomerServiceTables(m1Toc)).toBe(true)

      const prefix = legacyTargetOnlyDropPrefix(m1Toc)
      expect(prefix).toContain('DROP TABLE IF EXISTS public."ConversationReceiptState";')
      expect(prefix).toContain('DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";')
      expect(prefix).toContain('DROP TABLE IF EXISTS public."MerchantCsDutyState";')
      expect(prefix).toContain('DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();')
      expect(prefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();')
      expect(prefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();')
      expect(prefix).not.toContain('DROP TABLE IF EXISTS public."CustomerServicePlan";')

      // Direct restore + post-restore migrate deploy recreates ConversationReceiptState cleanly.
      await restoreDatabase(m1Dump, undefined, { databaseUrl: dstUrl })
      expect(await psqlScalar(dstUrlNoPass, `SELECT email FROM public."User" WHERE email = 'm1-pre-receipt-backup@test.local'`)).toBe('m1-pre-receipt-backup@test.local')
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."ConversationReceiptState"') IS NOT NULL`)).toBe('t')
      expect(
        await psqlScalar(
          dstUrlNoPass,
          `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='SupportTicket' AND column_name='lastVisibleActivityAt')`,
        ),
      ).toBe('t')
      expect(
        await psqlScalar(
          dstUrlNoPass,
          `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'SupportTicketMessage_sync_last_visible_activity_trg' AND NOT tgisinternal)`,
        ),
      ).toBe('t')

      expect(
        await psqlScalar(
          dstUrlNoPass,
          `SELECT to_regclass('public."SupportTicket_requester_channel_visible_id_idx"') IS NOT NULL AND to_regclass('public."PreSalesConversation_buyer_status_activity_id_idx"') IS NOT NULL`,
        ),
      ).toBe('t')

      // v3 restore + post-restore migrate deploy.
      await restoreDatabase(m1Dump, [], { databaseUrl: dstUrl })
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."ConversationReceiptState"') IS NOT NULL`)).toBe('t')
      expect(
        await psqlScalar(
          dstUrlNoPass,
          `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='SupportTicket' AND column_name='lastVisibleActivityAt')`,
        ),
      ).toBe('t')
      expect(
        await psqlScalar(
          dstUrlNoPass,
          `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'SupportTicketMessage_sync_last_visible_activity_trg' AND NOT tgisinternal)`,
        ),
      ).toBe('t')

      // Mid-transaction failure rolls back atomically, preserving target ConversationReceiptState canary row.
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', dstUrlNoPass, '-c', `
        INSERT INTO public."ConversationReceiptState" ("conversationType", "conversationId", "readerSide", "lastViewedPublicMessageId", "updatedAt")
        VALUES ('pre_sales', 424242, 'merchant', 99, NOW());
      `], { env: pgEnv })
      await expect(
        restoreDatabase(m1Dump, [{
          storedObjectId: 999999,
          key: 'product-videos/v1/22222222-2222-4222-8222-222222222222/video.mp4',
          archivePath: `video-objects/${'c'.repeat(64)}`,
          mimeType: 'video/mp4',
          size: 123,
          sha256: 'd'.repeat(64),
        }], { databaseUrl: dstUrl }),
      ).rejects.toThrow()
      expect(
        await psqlScalar(dstUrlNoPass, `SELECT "lastViewedPublicMessageId" FROM public."ConversationReceiptState" WHERE "conversationId" = 424242`),
      ).toBe('99')
    } finally {
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${srcDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${dstDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  }, 180_000)

  it('restores pre-P1 and full-P1 portable backups cleanly (direct + v3), verifies 3 P1 trigger functions & atomic rollback (Multi-CS P1)', async () => {
    const baseUrl = new URL(process.env.DATABASE_URL!)
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
    const srcDb = `monexus_test_p1_src_${suffix}`
    const dstDb = `monexus_test_p1_dst_${suffix}`
    const makeDbUrl = (dbName: string, includePass: boolean) => {
      const next = new URL(baseUrl.toString())
      next.pathname = `/${dbName}`
      next.searchParams.delete('schema')
      if (!includePass) next.password = ''
      return next.toString()
    }
    const pgEnv = { ...process.env, ...(baseUrl.password ? { PGPASSWORD: decodeURIComponent(baseUrl.password) } : {}) }
    const adminUrlNoPass = makeDbUrl('postgres', false)
    const srcUrlNoPass = makeDbUrl(srcDb, false)
    const dstUrlNoPass = makeDbUrl(dstDb, false)
    const dstUrl = makeDbUrl(dstDb, true)
    const tmpDir = await fsp.mkdtemp(pathMod.join(os.tmpdir(), 'monexus-p1-backup-'))
    const psqlScalar = async (dbUrl: string, sql: string) =>
      (await execFileAsync('psql', ['-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '--dbname', dbUrl, '-c', sql], { env: pgEnv })).stdout.trim()

    try {
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${srcDb}"`], { env: pgEnv })
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${dstDb}"`], { env: pgEnv })

      const baseSchemaSql = pathMod.join(tmpDir, 'schema.sql')
      const baseMigrationsSql = pathMod.join(tmpDir, 'migrations.sql')
      const testDbNoPass = makeDbUrl(baseUrl.pathname.replace(/^\//, ''), false)
      await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '--file', baseSchemaSql, '--dbname', testDbNoPass], { env: pgEnv })
      await execFileAsync('pg_dump', ['--data-only', '--no-owner', '--no-privileges', '--table=public."_prisma_migrations"', '--file', baseMigrationsSql, '--dbname', testDbNoPass], { env: pgEnv })
      for (const db of [srcUrlNoPass, dstUrlNoPass]) {
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseSchemaSql], { env: pgEnv })
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseMigrationsSql], { env: pgEnv })
      }

      // Vintage 4 (full P1): dump complete P1 DB -> zero target-only drop prefix -> preserves all 3 functions!
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', srcUrlNoPass, '-c', `
        INSERT INTO public."User" (email, password, nickname, role, status, "emailVerified", "updatedAt")
        VALUES ('full-p1-backup@test.local', 'hash-placeholder', 'FullP1', 'admin', 'active', NOW(), NOW());
      `], { env: pgEnv })
      const fullP1Dump = pathMod.join(tmpDir, 'full-p1.dump')
      await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', fullP1Dump, '--dbname', srcUrlNoPass], { env: pgEnv })
      const fullP1Toc = (await execFileAsync('pg_restore', ['--list', fullP1Dump], { env: pgEnv })).stdout
      expect(legacyTargetOnlyDropPrefix(fullP1Toc)).toBe('')
      await restoreDatabase(fullP1Dump, undefined, { databaseUrl: dstUrl })
      expect(await psqlScalar(dstUrlNoPass, `SELECT email FROM public."User" WHERE email = 'full-p1-backup@test.local'`)).toBe('full-p1-backup@test.local')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_policy_audit_immutable()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_presales_last_handled()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_support_ticket_last_handled()') IS NOT NULL`)).toBe('t')

      // Vintage 3 (pre-P1): strip ONLY Multi-CS P1 objects (keep ConversationReceiptState & all M1/PR2/PR4 tables)
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', srcUrlNoPass, '-c', `
        DROP TRIGGER IF EXISTS "MerchantCsPolicyAudit_immutable_trg" ON public."MerchantCsPolicyAudit";
        DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();
        DROP TRIGGER IF EXISTS "PreSalesConversation_sync_last_handled_trg" ON public."PreSalesConversation";
        DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();
        DROP TRIGGER IF EXISTS "SupportTicket_sync_last_handled_trg" ON public."SupportTicket";
        DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();
        DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";
        DROP TABLE IF EXISTS public."MerchantCsDutyState";
        DROP INDEX IF EXISTS public."PreSalesConversation_merchantId_lastHandledByUserId_status_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_lastHandledByUserId_status_idx";
        DROP INDEX IF EXISTS public."PreSalesConversation_merchantId_claimedByUserId_active_idx";
        DROP INDEX IF EXISTS public."SupportTicket_merchantId_claimedByUserId_active_idx";
        ALTER TABLE public."PreSalesConversation"
          DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledStaffId_fkey",
          DROP COLUMN IF EXISTS "lastHandledByUserId",
          DROP COLUMN IF EXISTS "lastHandledStaffId",
          DROP COLUMN IF EXISTS "claimEpoch";
        ALTER TABLE public."SupportTicket"
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledByUserId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledStaffId_fkey",
          DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey",
          DROP COLUMN IF EXISTS "assigneeStaffId",
          DROP COLUMN IF EXISTS "assignmentEpoch",
          DROP COLUMN IF EXISTS "lastHandledByUserId",
          DROP COLUMN IF EXISTS "lastHandledStaffId",
          DROP COLUMN IF EXISTS "claimEpoch";
        ALTER TABLE public."MerchantCsConfig"
          DROP CONSTRAINT IF EXISTS "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey",
          DROP COLUMN IF EXISTS "staffSharedReadEnabled",
          DROP COLUMN IF EXISTS "staffSharedReadUpdatedAt",
          DROP COLUMN IF EXISTS "staffSharedReadUpdatedByUserId";
        DELETE FROM public."_prisma_migrations" WHERE migration_name >= '20261226150000_multi_cs_p1_schema';
        INSERT INTO public."User" (email, password, nickname, role, status, "emailVerified", "updatedAt")
        VALUES ('pre-p1-backup@test.local', 'hash-placeholder', 'PreP1', 'admin', 'active', NOW(), NOW());
      `], { env: pgEnv })

      const preP1Dump = pathMod.join(tmpDir, 'pre-p1.dump')
      await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', preP1Dump, '--dbname', srcUrlNoPass], { env: pgEnv })
      const preP1Toc = (await execFileAsync('pg_restore', ['--list', preP1Dump], { env: pgEnv })).stdout
      const preP1Prefix = legacyTargetOnlyDropPrefix(preP1Toc)
      expect(preP1Prefix).toContain('DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();')
      expect(preP1Prefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();')
      expect(preP1Prefix).toContain('DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();')
      expect(preP1Prefix).toContain('DROP TABLE IF EXISTS public."MerchantCsPolicyAudit";')
      expect(preP1Prefix).toContain('DROP TABLE IF EXISTS public."MerchantCsDutyState";')
      expect(preP1Prefix).not.toContain('DROP TABLE IF EXISTS public."ConversationReceiptState";')

      // Direct restore onto full P1 target -> P1 functions & tables removed cleanly, then migrate deploy rebuilds!
      await restoreDatabase(preP1Dump, undefined, { databaseUrl: dstUrl })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_policy_audit_immutable()') IS NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_presales_last_handled()') IS NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_support_ticket_last_handled()') IS NULL`)).toBe('t')
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."MerchantCsPolicyAudit"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."MerchantCsDutyState"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_policy_audit_immutable()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_presales_last_handled()') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regprocedure('public.cs_sync_support_ticket_last_handled()') IS NOT NULL`)).toBe('t')

      // v3 SQL restore + migrate deploy rebuild
      await restoreDatabase(preP1Dump, [], { databaseUrl: dstUrl })
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."MerchantCsDutyState"') IS NOT NULL`)).toBe('t')

      // Atomic rollback on mid-tx error preserves target-DB P1 duty row canary
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', dstUrlNoPass, '-c', `
        INSERT INTO public."Merchant" ("userId", name, status, "commissionRate", "updatedAt")
        SELECT id, 'P1CanaryShop', 'active', 0.1, NOW() FROM public."User" WHERE email = 'pre-p1-backup@test.local';
        INSERT INTO public."MerchantCsDutyState" ("merchantId", "userId", "dutyStatus", "statusUpdatedAt", "updatedByUserId", version, "updatedAt")
        SELECT m.id, u.id, 'active', NOW(), u.id, 7, NOW()
        FROM public."Merchant" m JOIN public."User" u ON u.id = m."userId"
        WHERE m.name = 'P1CanaryShop';
      `], { env: pgEnv })
      await expect(
        restoreDatabase(preP1Dump, [{
          storedObjectId: 999999,
          key: 'product-videos/v1/33333333-3333-4333-8333-333333333333/video.mp4',
          archivePath: `video-objects/${'e'.repeat(64)}`,
          mimeType: 'video/mp4',
          size: 123,
          sha256: 'f'.repeat(64),
        }], { databaseUrl: dstUrl }),
      ).rejects.toThrow()
      expect(
        await psqlScalar(dstUrlNoPass, `SELECT version FROM public."MerchantCsDutyState" WHERE version = 7`),
      ).toBe('7')
    } finally {
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${srcDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${dstDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  }, 180_000)
})
