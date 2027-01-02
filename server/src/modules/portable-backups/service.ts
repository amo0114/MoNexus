import { isAccountBanned } from '../accountGovernance/status.js'
import { logger } from '../../lib/logger.js'
import { exportVideoObjects, restoreVideoObjects, rebindRestoredVideos, validateVideoManifest, videoRestoreSql, type VideoBackupObject } from '../productVideos/backup.js'
import { getDeliveryStorageForProvider } from '../../lib/storage/delivery.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { config } from '../../config/index.js'
import { badRequest, conflict, HttpError, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getStorage } from '../../lib/storage/index.js'
import { getDeliveryStorage } from '../../lib/storage/delivery.js'
import { invalidateProductPublicCache } from '../../lib/productCatalog/publicCache.js'
import {
  createTarGz,
  decryptArchive,
  encryptArchive,
  extractTarGz,
  type PortableBackupManifest,
  type PortableObjectManifest,
  runProgram,
  sha256File,
} from './archive.js'

const DOWNLOAD_TTL_MS = 60 * 60 * 1000
const BUNDLE_EXTENSION = '.monexus-backup'
const RESTORABLE_OBJECT_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])
// Uploads created by MoNexus are content-addressed via hashKey(). Restricting
// portable bundles to this namespace prevents an administrator from
// accidentally exporting every unrelated object from a shared S3 bucket.
const PORTABLE_OBJECT_KEY = /^[a-f0-9]{32}\.(?:png|jpeg|webp|gif)$/
// P5：交付文件对象键 = 全量 sha256 + 短扩展名（tmp/ 临时对象不进备份）。
const DELIVERY_OBJECT_KEY = /^[a-f0-9]{64}\.[a-z0-9]{1,10}$/

type JobState = 'running' | 'ready' | 'failed'

interface PortableBackupJob {
  id: string
  adminUserId: number
  createdAt: Date
  state: JobState
  filePath?: string
  fileName?: string
  byteSize?: number
  objectCount?: number
  error?: string
  workDirectory: string
}

export interface PortableBackupJobView {
  id: string
  createdAt: Date
  state: JobState
  fileName?: string
  byteSize?: number
  objectCount?: number
  error?: string
}

const jobs = new Map<string, PortableBackupJob>()
let activeOperationId: string | null = null

export async function startPortableBackup(adminUserId: number, passphrase: string) {
  acquireOperation()
  let workDirectory: string
  try {
    await fsp.mkdir(config.portableBackupWorkDir, { recursive: true, mode: 0o700 })
    workDirectory = await fsp.mkdtemp(path.join(config.portableBackupWorkDir, 'export-'))
  } catch (err) {
    activeOperationId = null
    throw err
  }
  const job: PortableBackupJob = {
    id: crypto.randomUUID(),
    adminUserId,
    createdAt: new Date(),
    state: 'running',
    workDirectory,
  }
  activeOperationId = job.id
  jobs.set(job.id, job)

  void runExport(job, passphrase)
  return toJobView(job)
}

export function getPortableBackupJob(adminUserId: number, id: string) {
  const job = jobs.get(id)
  if (!job || job.adminUserId !== adminUserId) throw notFound('备份任务不存在')
  return toJobView(job)
}

export function getPortableBackupDownload(adminUserId: number, id: string) {
  const job = jobs.get(id)
  if (!job || job.adminUserId !== adminUserId) throw notFound('备份任务不存在')
  if (job.state !== 'ready' || !job.filePath || !job.fileName) {
    throw conflict('备份文件尚未准备完成')
  }
  return { filePath: job.filePath, fileName: job.fileName }
}

export async function importPortableBackup(
  adminUserId: number,
  filePath: string,
  passphrase: string
) {
  acquireOperation()
  let workDirectory: string | undefined
  let storage: Awaited<ReturnType<typeof getStorage>> | undefined
  let deliveryStorage: Awaited<ReturnType<typeof getDeliveryStorage>> | undefined
  const restoredObjectKeys: string[] = []
  const restoredDeliveryKeys: string[] = []
  const restoredVideoKeys: string[] = []
  const restoredObjectUrls = new Map<string, string>()
  // pg_restore is executed in one PostgreSQL transaction. Keep this separate
  // from "started": when it fails, the database is still the untouched empty
  // target and the objects written during this attempt can be removed safely.
  // Once it commits, objects must remain: the restored database refers to them
  // even if a later compatibility migration or audit write fails.
  let databaseRestoreCommitted = false

  try {
    const operator = await prisma.user.findUnique({
      where: { id: adminUserId },
      select: {
        id: true,
        email: true,
        password: true,
        nickname: true,
        emailVerified: true,
        role: true,
        status: true,
      },
    })
    if (!operator || operator.role !== 'admin' || await isAccountBanned(operator.id)) {
      throw notFound('当前引导管理员不存在')
    }

    const uploaded = await fsp.stat(filePath)
    if (uploaded.size > config.portableBackupMaxBytes) {
      throw badRequest('备份文件超过服务器允许的大小', 'FILE_TOO_LARGE')
    }

    await fsp.mkdir(config.portableBackupWorkDir, { recursive: true, mode: 0o700 })
    workDirectory = await fsp.mkdtemp(path.join(config.portableBackupWorkDir, 'import-'))
    const decrypted = path.join(workDirectory, 'payload.tar.gz')
    const extracted = path.join(workDirectory, 'payload')
    await fsp.mkdir(extracted, { mode: 0o700 })

    await decryptArchive(filePath, decrypted, passphrase)
    await extractTarGz(decrypted, extracted)
    const manifest = await readAndValidateManifest(extracted)
    const deliveryObjects = manifest.deliveryObjects ?? []
    await assertTargetIsFresh(
      operator.id,
      manifest.objects.map(object => object.key),
      deliveryObjects.map(object => object.key),
    )

    // Restore blobs before DB references become visible. If an object cannot
    // be restored, the target DB remains untouched and the import can be
    // retried after fixing storage configuration.
    storage = await getStorage()
    for (const object of manifest.objects) {
      const source = path.join(extracted, object.archivePath)
      const content = await fsp.readFile(source)
      if (content.length !== object.size || sha256Buffer(content) !== object.sha256) {
        throw new Error('备份对象校验失败')
      }
      // Record before writing so an ambiguous network failure can still be
      // cleaned up safely. Target storage was verified empty beforehand.
      restoredObjectKeys.push(object.key)
      const restored = await storage.putAtKey(object.key, content, object.mimeType)
      restoredObjectUrls.set(object.key, restored.url)
    }

    // P5：交付文件对象恢复进私有桶（DB 里 DeliveryFile.key 即引用，无 URL 改写）。
    deliveryStorage = await getDeliveryStorage()
    for (const object of deliveryObjects) {
      const source = path.join(extracted, object.archivePath)
      const content = await fsp.readFile(source)
      if (content.length !== object.size || sha256Buffer(content) !== object.sha256) {
        throw new Error('备份对象校验失败')
      }
      restoredDeliveryKeys.push(object.key)
      await deliveryStorage.putObjectAt(object.key, content)
    }

    await restoreVideoObjects(manifest.videoObjects ?? [], extracted, restoredVideoKeys)

    const databaseDump = path.join(extracted, manifest.database.archivePath)
    if (await sha256File(databaseDump) !== manifest.database.sha256) {
      throw new Error('数据库转储校验失败')
    }

    await restoreDatabase(databaseDump, manifest.formatVersion === 3 ? manifest.videoObjects ?? [] : undefined)
    databaseRestoreCommitted = true
    await runDatabaseMigrations()
    await prisma.$disconnect()

    // pg_restore replaces all business rows. Recreate the current bootstrap
    // operator so the new instance remains controllable, and force every
    // imported account to establish a fresh session.
    const restoredOperator = await prisma.user.upsert({
      where: { email: operator.email },
      update: {
        password: operator.password,
        nickname: operator.nickname,
        emailVerified: operator.emailVerified,
        role: 'admin',
        status: 'active',
      },
      create: {
        email: operator.email,
        password: operator.password,
        nickname: operator.nickname,
        emailVerified: operator.emailVerified,
        role: 'admin',
        status: 'active',
      },
    })
    if (manifest.formatVersion !== 3) await rebindRestoredVideos([])
    const rewrittenProductImages = await rewriteRestoredProductImageUrls(restoredObjectUrls)
    await prisma.$transaction([
      prisma.authNetworkSnapshot.deleteMany(),
      prisma.pendingRegistration.deleteMany(),
      prisma.refreshToken.deleteMany(),
      prisma.authChallenge.deleteMany(),
      prisma.passwordResetToken.deleteMany(),
      prisma.emailVerificationToken.deleteMany(),
      prisma.adminLog.create({
        data: {
          adminUserId: restoredOperator.id,
          action: '导入可移植备份',
          targetType: 'portable_backup',
          detail: `已恢复 ${manifest.objects.length} 个公开对象、${(manifest.deliveryObjects ?? []).length} 个交付文件对象、${(manifest.videoObjects ?? []).length} 个视频对象、改写 ${rewrittenProductImages} 个商品图片地址；所有旧会话已撤销`,
        },
      }),
    ])
    // A fresh target can still have cached an empty public product list before
    // the operator reaches the restore screen. Bump that version after the
    // database becomes visible so first visitors do not see the stale empty
    // response.
    await invalidateProductPublicCache(0, { list: true })

    return { objectCount: manifest.objects.length, reauthenticate: true }
  } catch (err) {
    if (!databaseRestoreCommitted && storage && restoredObjectKeys.length > 0) {
      await Promise.allSettled(restoredObjectKeys.map(key => storage!.deleteAtKey(key)))
    }
    if (!databaseRestoreCommitted && deliveryStorage && restoredDeliveryKeys.length > 0) {
      await Promise.allSettled(restoredDeliveryKeys.map(key => deliveryStorage!.delete(key)))
    }
    if (!databaseRestoreCommitted && restoredVideoKeys.length) {
      const videoStorage = await getDeliveryStorageForProvider(null)
      const cleanup = await Promise.allSettled(restoredVideoKeys.map(key => videoStorage.delete(key, AbortSignal.timeout(5000))))
      const failures = cleanup.filter(result => result.status === 'rejected').length
      if (failures) logger.warn({ failedObjects: failures }, 'video restore compensation incomplete; orphan cleanup or operator retry required')
    }
    if (err instanceof HttpError) throw err
    throw badRequest('导入失败：备份文件、口令或目标实例状态无效')
  } finally {
    activeOperationId = null
    await fsp.rm(workDirectory ?? filePath, { recursive: true, force: true })
    if (workDirectory) await fsp.rm(filePath, { force: true })
  }
}

async function runExport(job: PortableBackupJob, passphrase: string) {
  try {
    const staging = path.join(job.workDirectory, 'staging')
    const objectDirectory = path.join(staging, 'objects')
    const databaseDump = path.join(staging, 'database.dump')
    await fsp.mkdir(objectDirectory, { recursive: true, mode: 0o700 })

    await fsp.mkdir(path.join(staging, 'video-objects'), { recursive: true, mode: 0o700 })
    const videoObjects = await prisma.$transaction(async tx => {
      const [snapshot] = await tx.$queryRaw<Array<{ snapshot: string }>>`SELECT pg_export_snapshot() AS snapshot`
      await dumpDatabase(databaseDump, snapshot.snapshot)
      return exportVideoObjects(tx, staging)
    }, { isolationLevel: 'RepeatableRead', timeout: 60 * 60 * 1000 })
    const storage = await getStorage()
    const objectManifest: PortableObjectManifest[] = []
    const listedObjects = (await storage.list()).filter(object => isPortableObjectKey(object.key))

    for (const listed of listedObjects) {
      const object = await storage.get(listed.key)
      if (!object) throw new Error('对象存储在备份期间发生变化，请重新创建备份')
      const objectName = crypto.createHash('sha256').update(listed.key).digest('hex')
      const archivePath = `objects/${objectName}`
      const destination = path.join(staging, archivePath)
      await fsp.writeFile(destination, object.buffer, { flag: 'wx', mode: 0o600 })
      objectManifest.push({
        key: listed.key,
        archivePath,
        mimeType: object.mimeType,
        size: object.buffer.length,
        sha256: sha256Buffer(object.buffer),
      })
    }

    // P5：私有交付桶纳入备份——否则受控文件是灾备盲区。
    const deliveryStorage = await getDeliveryStorage()
    const deliveryObjectDirectory = path.join(staging, 'delivery-objects')
    await fsp.mkdir(deliveryObjectDirectory, { recursive: true, mode: 0o700 })
    const deliveryObjectManifest: PortableObjectManifest[] = []
    const listedDeliveryObjects = (await deliveryStorage.list())
      .filter(object => DELIVERY_OBJECT_KEY.test(object.key))
    for (const listed of listedDeliveryObjects) {
      const buffer = await deliveryStorage.getObject(listed.key)
      if (!buffer) throw new Error('对象存储在备份期间发生变化，请重新创建备份')
      const objectName = crypto.createHash('sha256').update(listed.key).digest('hex')
      const archivePath = `delivery-objects/${objectName}`
      await fsp.writeFile(path.join(staging, archivePath), buffer, { flag: 'wx', mode: 0o600 })
      deliveryObjectManifest.push({
        key: listed.key,
        archivePath,
        mimeType: 'application/octet-stream',
        size: buffer.length,
        sha256: sha256Buffer(buffer),
      })
    }

    const databaseStat = await fsp.stat(databaseDump)
    const manifest: PortableBackupManifest = {
      formatVersion: 3,
      createdAt: job.createdAt.toISOString(),
      applicationVersion: process.env.npm_package_version ?? '1.0.0',
      database: {
        archivePath: 'database.dump',
        size: databaseStat.size,
        sha256: await sha256File(databaseDump),
      },
      objects: objectManifest,
      deliveryObjects: deliveryObjectManifest,
      videoObjects,
    }
    await fsp.writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    })

    const tarball = path.join(job.workDirectory, 'payload.tar.gz')
    const fileName = `monexus-${job.createdAt.toISOString().replace(/[:.]/g, '-')}${BUNDLE_EXTENSION}`
    const bundle = path.join(job.workDirectory, fileName)
    await createTarGz(staging, tarball)
    await encryptArchive(tarball, bundle, passphrase)
    const bundleStat = await fsp.stat(bundle)
    if (bundleStat.size > config.portableBackupMaxBytes) {
      throw new Error('备份包超过服务器允许的大小')
    }

    job.state = 'ready'
    job.filePath = bundle
    job.fileName = fileName
    job.byteSize = bundleStat.size
    job.objectCount = objectManifest.length + deliveryObjectManifest.length + videoObjects.length
    await prisma.adminLog.create({
      data: {
        adminUserId: job.adminUserId,
        action: '创建可移植备份',
        targetType: 'portable_backup',
        detail: `包含数据库、${objectManifest.length} 个公开对象与 ${deliveryObjectManifest.length} 个交付文件对象、${videoObjects.length} 个视频对象；不含环境密钥`,
      },
    })
    scheduleJobCleanup(job)
  } catch (err) {
    job.state = 'failed'
    job.error = err instanceof Error && err.message === '备份包超过服务器允许的大小'
      ? err.message
      : '备份创建失败，请检查数据库、对象存储和临时磁盘空间'
    scheduleJobCleanup(job)
  } finally {
    activeOperationId = null
  }
}

export async function dumpDatabase(destination: string, snapshot?: string) {
  const { url, env } = databaseProcessOptions()
  await runProgram('pg_dump', [
    '--format=custom',
    ...(snapshot ? ['--snapshot', snapshot] : []),
    '--no-owner',
    '--no-privileges',
    '--exclude-table-data=public."RefreshToken"',
    '--exclude-table-data=public."AuthChallenge"',
    '--exclude-table-data=public."AuthNetworkSnapshot"',
    '--exclude-table-data=public."PendingRegistration"',
    '--file', destination,
    '--dbname', url.toString(),
  ], { env })
}

const EXCLUDED_RESTORE_TABLE_DATA_PATTERN = /^\s*\d+;\s+\d+\s+\d+\s+TABLE DATA\s+public\s+"?(?:RefreshToken|AuthChallenge|AuthNetworkSnapshot|PendingRegistration)"?(?:\s|$)/i
const AUTH_NETWORK_SNAPSHOT_TABLE_DDL_PATTERN = /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?AuthNetworkSnapshot"?(?:\s|$)/im
// Child tables must precede parent tables when dropping target-only tables inside
// a single-transaction legacy restore before pg_restore's --clean drops parents.
const CUSTOMER_SERVICE_V1_TABLES = [
  'PreSalesContextSwitchReceipt',
  'PreSalesMessage',
  'CustomerServiceQuotaLedger',
  'CustomerServiceOutageCompensation',
  'CustomerServiceAiTask',
  'PreSalesConversation',
  'ConversationReadState',
  'CustomerServiceEntitlement',
  'CustomerServicePurchaseOrder',
  'CustomerServicePeriodGroup',
  'CustomerServicePlan',
  'MerchantCsConfig',
  'MerchantCsKnowledgeVersion',
  'MerchantCsPreviewPass',
  'CustomerServiceAiCircuitState',
] as const

const MULTI_CS_P1_TABLES = [
  'MerchantCsPolicyAudit',
  'MerchantCsDutyState',
] as const

const TARGET_ONLY_LEGACY_TABLES = [
  ...MULTI_CS_P1_TABLES.map((name) => ({
    name,
    pattern: new RegExp(`^\\s*\\d+;\\s+\\d+\\s+\\d+\\s+TABLE\\s+public\\s+"?${name}"?(?:\\s|$)`, 'im'),
  })),
  ...CUSTOMER_SERVICE_V1_TABLES.map((name) => ({
    name,
    pattern: new RegExp(`^\\s*\\d+;\\s+\\d+\\s+\\d+\\s+TABLE\\s+public\\s+"?${name}"?(?:\\s|$)`, 'im'),
  })),
  { name: 'BrowsingHistoryItem', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?BrowsingHistoryItem"?(?:\s|$)/im },
  { name: 'BrowsingHistoryState', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?BrowsingHistoryState"?(?:\s|$)/im },
  { name: 'AuthNetworkSnapshot', pattern: AUTH_NETWORK_SNAPSHOT_TABLE_DDL_PATTERN },
  { name: 'PendingRegistration', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?PendingRegistration"?(?:\s|$)/im },
  { name: 'TrafficResetGrantMail', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?TrafficResetGrantMail"?(?:\s|$)/im },
  { name: 'AiModelChannelRegistry', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?AiModelChannelRegistry"?(?:\s|$)/im },
  { name: 'ConversationReceiptState', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?ConversationReceiptState"?(?:\s|$)/im },
  // Media Pass Phase 1 + V2 TG-bind gift tables (child-first drop order for legacy restore compatibility).
  { name: 'MediaGiftEligibilityCheck', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?MediaGiftEligibilityCheck"?(?:\s|$)/im },
  { name: 'MediaTgBindGiftClaim', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?MediaTgBindGiftClaim"?(?:\s|$)/im },
  { name: 'MediaEntitlementOutbox', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?MediaEntitlementOutbox"?(?:\s|$)/im },
  { name: 'MediaEntitlementGrant', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?MediaEntitlementGrant"?(?:\s|$)/im },
  { name: 'MediaPass', pattern: /^\s*\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+"?MediaPass"?(?:\s|$)/im },
] as const

const NEWYEAR_2027_RESET_TARGET_ONLY_PREAMBLE = [
  'ALTER TABLE IF EXISTS public."TrafficResetBenefitGrant" DROP CONSTRAINT IF EXISTS "TrafficResetBenefitGrant_targetAccountLinkId_fkey";',
].join('\n') + '\n'

const MULTI_CS_P1_TARGET_ONLY_PREAMBLE = [
  // Break Multi-CS P1 triggers, functions, and reverse FKs on pre-P1 / M1 / pre-M1 archives
  // independently of CS v1 preamble so full M1 and pre-P1 archives restore cleanly.
  'DROP TRIGGER IF EXISTS "MerchantCsPolicyAudit_immutable_trg" ON public."MerchantCsPolicyAudit";',
  'DROP FUNCTION IF EXISTS public.cs_policy_audit_immutable();',
  'DROP TRIGGER IF EXISTS "PreSalesConversation_sync_last_handled_trg" ON public."PreSalesConversation";',
  'DROP FUNCTION IF EXISTS public.cs_sync_presales_last_handled();',
  'DROP TRIGGER IF EXISTS "SupportTicket_sync_last_handled_trg" ON public."SupportTicket";',
  'DROP FUNCTION IF EXISTS public.cs_sync_support_ticket_last_handled();',
  'ALTER TABLE IF EXISTS public."PreSalesConversation" DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledByUserId_fkey";',
  'ALTER TABLE IF EXISTS public."PreSalesConversation" DROP CONSTRAINT IF EXISTS "PreSalesConversation_lastHandledStaffId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledByUserId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_lastHandledStaffId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_assigneeStaffId_fkey";',
  'ALTER TABLE IF EXISTS public."MerchantCsConfig" DROP CONSTRAINT IF EXISTS "MerchantCsConfig_staffSharedReadUpdatedByUserId_fkey";',
].join('\n') + '\n'

const CS_V1_TARGET_ONLY_PREAMBLE = [
  // Break reverse FKs added onto pre-M1 tables before dropping target-only CS tables or parents.
  'ALTER TABLE IF EXISTS public."SupportTicketMessage" DROP CONSTRAINT IF EXISTS "SupportTicketMessage_aiTaskId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicketMessage" DROP CONSTRAINT IF EXISTS "SupportTicketMessage_knowledgeVersionId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicketMessage" DROP CONSTRAINT IF EXISTS "SupportTicketMessage_aiGenerationId_fkey";',
  'ALTER TABLE IF EXISTS public."SupportTicket" DROP CONSTRAINT IF EXISTS "SupportTicket_claimedByUserId_fkey";',
  'ALTER TABLE IF EXISTS public."AiGeneration" DROP CONSTRAINT IF EXISTS "AiGeneration_merchantId_fkey";',
  'DROP TRIGGER IF EXISTS "SupportTicketMessage_sync_sender_type_trg" ON public."SupportTicketMessage";',
  'DROP FUNCTION IF EXISTS public.support_ticket_message_sync_sender_type();',
].join('\n') + '\n'

/**
 * Removes `TABLE DATA` entries for ephemeral authentication tables from a
 * `pg_restore --list` TOC while preserving table DDL, constraints, indexes,
 * and all business data. Passing this filtered list to `pg_restore --use-list`
 * ensures even legacy backups never commit session or MFA challenge rows into
 * the target database before post-restore cleanup runs.
 */
export function filterRestoreTocList(toc: string): string {
  return toc
    .split('\n')
    .filter(line => !EXCLUDED_RESTORE_TABLE_DATA_PATTERN.test(line))
    .join('\n')
}

export function archiveIncludesAuthNetworkSnapshotTable(toc: string): boolean {
  return AUTH_NETWORK_SNAPSHOT_TABLE_DDL_PATTERN.test(toc)
}

export function archiveIncludesBrowsingHistoryTables(toc: string): boolean {
  return TARGET_ONLY_LEGACY_TABLES
    .filter(table => table.name === 'BrowsingHistoryItem' || table.name === 'BrowsingHistoryState')
    .every(table => table.pattern.test(toc))
}

export function archiveIncludesCustomerServiceTables(toc: string): boolean {
  const csNames = new Set<string>(CUSTOMER_SERVICE_V1_TABLES)
  return TARGET_ONLY_LEGACY_TABLES
    .filter(table => csNames.has(table.name))
    .every(table => table.pattern.test(toc))
}

export function legacyTargetOnlyDropPrefix(toc: string): string {
  const p1Names = new Set<string>(MULTI_CS_P1_TABLES)
  const csNames = new Set<string>(CUSTOMER_SERVICE_V1_TABLES)
  const missingTables = TARGET_ONLY_LEGACY_TABLES.filter(table => !table.pattern.test(toc))
  const needsNewYearResetPreamble = missingTables.some(table => table.name === 'TrafficResetGrantMail')
  const needsP1Preamble = missingTables.some(table => p1Names.has(table.name))
  const needsCsPreamble = missingTables.some(table => csNames.has(table.name))
  const preamble = (needsNewYearResetPreamble ? NEWYEAR_2027_RESET_TARGET_ONLY_PREAMBLE : '')
    + (needsP1Preamble ? MULTI_CS_P1_TARGET_ONLY_PREAMBLE : '')
    + (needsCsPreamble ? CS_V1_TARGET_ONLY_PREAMBLE : '')
  const drops = missingTables
    .map(table => `DROP TABLE IF EXISTS public."${table.name}";\n`)
    .join('')
  return preamble + drops
}

export async function writeCombinedRestoreSql(
  destination: string,
  prefix: string,
  bodySqlFile: string,
  suffix: string,
  io?: {
    createReadStream?: (filePath: string) => NodeJS.ReadableStream
    createWriteStream?: (filePath: string, options: { mode: number }) => NodeJS.WritableStream
  },
): Promise<void> {
  const makeReadStream = io?.createReadStream ?? ((filePath: string) => fs.createReadStream(filePath))
  const makeWriteStream = io?.createWriteStream ?? ((filePath: string, options: { mode: number }) => fs.createWriteStream(filePath, options))

  async function* combinedChunks(): AsyncGenerator<Buffer | string> {
    if (prefix) {
      yield Buffer.from(prefix, 'utf8')
    }
    const bodyStream = makeReadStream(bodySqlFile)
    for await (const chunk of bodyStream) {
      yield typeof chunk === 'string' || Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    }
    if (suffix) {
      yield Buffer.from(suffix, 'utf8')
    }
  }

  // Single pipeline owns the entire destination stream lifecycle from open
  // through final flush, ensuring async open/write errors (e.g. ENOSPC,
  // EACCES, ENOENT) reject the promise instead of crashing Node with an
  // unhandled 'error' event.
  await pipeline(
    Readable.from(combinedChunks(), { objectMode: false }),
    makeWriteStream(destination, { mode: 0o600 }),
  )
}

export async function restoreDatabase(
  source: string,
  videoObjects?: VideoBackupObject[],
  options?: { databaseUrl?: string },
) {
  const { url, env } = databaseProcessOptions(options?.databaseUrl)
  const rawToc = await runProgram('pg_restore', ['--list', source], { env })
  const filteredTocPath = path.join(path.dirname(source), 'restore.list')
  await fsp.writeFile(filteredTocPath, filterRestoreTocList(rawToc), { mode: 0o600 })

  // Pre-migration archives may omit newer target-only tables (e.g.
  // BrowsingHistoryItem/BrowsingHistoryState or AuthNetworkSnapshot) whose FKs
  // reference User/Product/SecurityEvent. Dropping target-only tables in
  // child-first order inside the same `--single-transaction` before pg_restore's
  // `--clean` drops parent tables prevents FK dependency failures while preserving
  // atomic rollback on any restore error; subsequent `runDatabaseMigrations()`
  // recreates the tables.
  const legacyDropPrefix = legacyTargetOnlyDropPrefix(rawToc)

  if (videoObjects !== undefined || legacyDropPrefix.length > 0) {
    const bodySqlFile = path.join(path.dirname(source), 'restore.body.sql')
    const sqlFile = path.join(path.dirname(source), 'restore.sql')
    await runProgram(
      'pg_restore',
      ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--use-list', filteredTocPath, '--file', bodySqlFile, source],
      { env },
    )
    const prefix = legacyDropPrefix
    const suffix = videoObjects !== undefined ? videoRestoreSql(videoObjects) : ''
    await writeCombinedRestoreSql(sqlFile, prefix, bodySqlFile, suffix)
    await runProgram('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '--dbname', url.toString(), '--file', sqlFile], { env })
    return
  }
  await runProgram('pg_restore', [
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    '--use-list',
    filteredTocPath,
    '--exit-on-error',
    // PostgreSQL supports transactional DDL. This makes a malformed or
    // incompatible dump fail without leaving the deliberately-empty target
    // database in a half-restored state.
    '--single-transaction',
    '--dbname', url.toString(),
    source,
  ], { env })
}

async function runDatabaseMigrations() {
  // A destination on a newer MoNexus release can have migrations that the
  // source backup never saw. Apply those only after the source dump commits.
  await runProgram('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd() })
}

async function readAndValidateManifest(extractedDirectory: string) {
  const manifestPath = path.join(extractedDirectory, 'manifest.json')
  let parsed: unknown
  try {
    parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
  } catch {
    throw new Error('备份清单无效')
  }

  if (!parsed || typeof parsed !== 'object') throw new Error('备份清单无效')
  const manifest = parsed as PortableBackupManifest
  if (
    (manifest.formatVersion !== 1 && manifest.formatVersion !== 2 && manifest.formatVersion !== 3) ||
    !manifest.database ||
    manifest.database.archivePath !== 'database.dump' ||
    !isSha256(manifest.database.sha256) ||
    !Number.isSafeInteger(manifest.database.size) || manifest.database.size < 0 ||
    !Array.isArray(manifest.objects)
  ) {
    throw new Error('备份格式不受支持')
  }

  const seenKeys = new Set<string>()
  const seenPaths = new Set<string>()
  for (const object of manifest.objects) {
    if (
      !object || typeof object !== 'object' ||
      typeof object.key !== 'string' || !isPortableObjectKey(object.key) ||
      typeof object.mimeType !== 'string' || !RESTORABLE_OBJECT_MIME_TYPES.has(object.mimeType) ||
      !/^objects\/[a-f0-9]{64}$/.test(object.archivePath) ||
      !Number.isSafeInteger(object.size) || object.size < 0 ||
      !isSha256(object.sha256) ||
      seenKeys.has(object.key) || seenPaths.has(object.archivePath)
    ) {
      throw new Error('备份对象清单无效')
    }
    seenKeys.add(object.key)
    seenPaths.add(object.archivePath)
  }

  // P5（v2）：交付文件对象清单。v1 包没有该字段（旧备份，兼容导入）。
  if (manifest.deliveryObjects !== undefined) {
    if (manifest.formatVersion < 2 || !Array.isArray(manifest.deliveryObjects)) {
      throw new Error('备份格式不受支持')
    }
    for (const object of manifest.deliveryObjects) {
      if (
        !object || typeof object !== 'object' ||
        typeof object.key !== 'string' || !DELIVERY_OBJECT_KEY.test(object.key) ||
        object.mimeType !== 'application/octet-stream' ||
        !/^delivery-objects\/[a-f0-9]{64}$/.test(object.archivePath) ||
        !Number.isSafeInteger(object.size) || object.size < 0 ||
        !isSha256(object.sha256) ||
        seenKeys.has(object.key) || seenPaths.has(object.archivePath)
      ) {
        throw new Error('备份对象清单无效')
      }
      seenKeys.add(object.key)
      seenPaths.add(object.archivePath)
    }
  }
  if (manifest.videoObjects !== undefined) {
    if (manifest.formatVersion !== 3) throw new Error('备份格式不受支持')
    validateVideoManifest(manifest.videoObjects)
  } else if (manifest.formatVersion === 3) throw new Error('视频备份清单缺失')
  return manifest
}

async function assertTargetIsFresh(
  operatorId: number,
  incomingObjectKeys: string[],
  incomingDeliveryKeys: string[] = []
) {
  const [otherUsers, products, merchants, orders, inventory, inventoryLogs, pointLogs, checkins, invites, reviews, settlements, deliveries, events, announcements, deliveryFiles, fileGrants, videoAssets] = await Promise.all([
    prisma.user.count({ where: { id: { not: operatorId } } }),
    prisma.product.count(),
    prisma.merchant.count(),
    prisma.order.count(),
    prisma.inventoryItem.count(),
    prisma.inventoryLog.count(),
    prisma.pointLog.count(),
    prisma.checkinRecord.count(),
    prisma.inviteRelation.count(),
    prisma.review.count(),
    prisma.settlement.count(),
    prisma.deliveryRecord.count(),
    prisma.orderStatusEvent.count(),
    prisma.announcement.count(),
    prisma.deliveryFile.count(),
    prisma.fileGrantLog.count(),
    prisma.productVideoAsset.count(),
  ])
  if ([otherUsers, products, merchants, orders, inventory, inventoryLogs, pointLogs, checkins, invites, reviews, settlements, deliveries, events, announcements, deliveryFiles, fileGrants, videoAssets].some(count => count > 0)) {
    throw conflict('仅允许向空实例导入备份')
  }

  const storage = await getStorage()
  const existingKeys = new Set((await storage.list()).map(object => object.key))
  if (incomingObjectKeys.some(key => existingKeys.has(key))) {
    throw conflict('目标对象存储已存在同名 MoNexus 文件，拒绝覆盖或合并')
  }
  if (incomingDeliveryKeys.length > 0) {
    const deliveryStorage = await getDeliveryStorage()
    const existingDeliveryKeys = new Set((await deliveryStorage.list()).map(object => object.key))
    if (incomingDeliveryKeys.some(key => existingDeliveryKeys.has(key))) {
      throw conflict('目标交付文件存储已存在同名对象，拒绝覆盖或合并')
    }
  }
}

function acquireOperation() {
  if (activeOperationId) throw conflict('已有备份或恢复任务正在执行')
  // Reserve synchronously, before any mkdir/IO await can allow another
  // administrator to start a competing operation.
  activeOperationId = 'pending'
}

function toJobView(job: PortableBackupJob): PortableBackupJobView {
  return {
    id: job.id,
    createdAt: job.createdAt,
    state: job.state,
    ...(job.fileName ? { fileName: job.fileName } : {}),
    ...(job.byteSize !== undefined ? { byteSize: job.byteSize } : {}),
    ...(job.objectCount !== undefined ? { objectCount: job.objectCount } : {}),
    ...(job.error ? { error: job.error } : {}),
  }
}

function scheduleJobCleanup(job: PortableBackupJob) {
  const timer = setTimeout(() => {
    jobs.delete(job.id)
    void fsp.rm(job.workDirectory, { recursive: true, force: true })
  }, DOWNLOAD_TTL_MS)
  timer.unref()
}

function sha256Buffer(buffer: Buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function isPortableObjectKey(value: unknown): value is string {
  return typeof value === 'string' && PORTABLE_OBJECT_KEY.test(value)
}

async function rewriteRestoredProductImageUrls(restoredObjectUrls: Map<string, string>) {
  if (restoredObjectUrls.size === 0) return 0

  const products = await prisma.product.findMany({
    select: { id: true, imageUrl: true, images: true },
  })
  const updates = products.flatMap(product => {
    const imageUrl = rewriteStoredObjectUrl(product.imageUrl, restoredObjectUrls)
    const images = product.images.map(url => rewriteStoredObjectUrl(url, restoredObjectUrls) ?? url)
    const imageChanged = imageUrl !== product.imageUrl
    const imagesChanged = images.some((url, index) => url !== product.images[index])
    if (!imageChanged && !imagesChanged) return []
    return [prisma.product.update({
      where: { id: product.id },
      data: {
        ...(imageChanged ? { imageUrl } : {}),
        ...(imagesChanged ? { images } : {}),
      },
    })]
  })
  await prisma.$transaction(updates)
  return updates.length
}

function rewriteStoredObjectUrl(value: string | null, restoredObjectUrls: Map<string, string>) {
  if (!value) return value
  let key: string | undefined
  try {
    key = decodeURIComponent(new URL(value, 'https://portable-backup.invalid').pathname)
      .split('/')
      .filter(Boolean)
      .at(-1)
  } catch {
    return value
  }
  return key && restoredObjectUrls.get(key) ? restoredObjectUrls.get(key)! : value
}

function databaseProcessOptions(databaseUrlOverride?: string) {
  const url = new URL(databaseUrlOverride ?? config.databaseUrl)
  const password = decodeURIComponent(url.password)
  url.password = ''
  url.searchParams.delete('schema')
  return {
    url,
    env: {
      ...process.env,
      ...(password ? { PGPASSWORD: password } : {}),
    },
  }
}
