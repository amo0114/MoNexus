import { createHash, randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { Prisma } from '@prisma/client'
import multer, { MulterError } from 'multer'
import { badRequest, HttpError, notFound } from '../../lib/httpError.js'
import { detectImageMime, validateImageStructure } from '../../lib/imageStructure.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { getDeliveryStorageForProvider, getDeliveryStorageForWrite } from '../../lib/storage/delivery.js'
import { registerStoredObject } from '../../lib/storage/storedObjectRegistry.js'
import { MAX_ATTACHMENTS } from './schema.js'

const MAX_FILE_SIZE = 5 * 1024 * 1024
const ALLOWED = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const
type AttachmentMime = keyof typeof ALLOWED

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_ATTACHMENTS },
})

/** Multipart parser for ticket messages; files are optional and validated in `validateImages`. */
export function parseAttachments(req: Request, res: Response, next: NextFunction) {
  upload.array('files', MAX_ATTACHMENTS)(req, res, (err: unknown) => {
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(badRequest('单张图片不能超过 5MB', 'FILE_TOO_LARGE'))
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')
        return next(badRequest(`每条消息最多 ${MAX_ATTACHMENTS} 张图片`))
      return next(badRequest(err.message))
    }
    next(err)
  })
}

export type ValidImage = { buffer: Buffer; mimeType: AttachmentMime; sha256: string }

export function validateImages(files: Express.Multer.File[] | undefined): ValidImage[] {
  return (files ?? []).map((file) => {
    const mime = detectImageMime(file.buffer)
    if (!mime || mime !== file.mimetype || !(mime in ALLOWED))
      throw badRequest('仅支持 PNG / JPEG / WebP 图片', 'UNSUPPORTED_MEDIA_TYPE')
    if (!validateImageStructure(file.buffer, mime))
      throw badRequest('图片文件结构无效或包含多余数据', 'UNSUPPORTED_MEDIA_TYPE')
    return {
      buffer: file.buffer,
      mimeType: mime as AttachmentMime,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
    }
  })
}

export type UploadedImage = ValidImage & { objectKey: string; providerConfigId: number | null }

/** Written before the message transaction; `discardUploads` undoes it when that transaction fails. */
export async function uploadImages(images: ValidImage[]): Promise<UploadedImage[]> {
  if (images.length === 0) return []
  const { adapter, providerConfigId } = await getDeliveryStorageForWrite()
  const uploaded: UploadedImage[] = []
  try {
    for (const image of images) {
      const objectKey = `support-attachments/${randomUUID()}.${ALLOWED[image.mimeType]}`
      await adapter.putObjectAt(objectKey, image.buffer)
      uploaded.push({ ...image, objectKey, providerConfigId })
    }
  } catch (err) {
    await discardUploads(uploaded)
    throw err
  }
  return uploaded
}

export async function discardUploads(images: UploadedImage[]) {
  for (const image of images) {
    try {
      const storage = await getDeliveryStorageForProvider(image.providerConfigId)
      await storage.delete(image.objectKey)
    } catch (err) {
      // The unreferenced-object scan in lib/fileCleanup.ts removes what is left behind.
      logger.warn({ err, objectKey: image.objectKey }, 'support attachment cleanup failed')
    }
  }
}

/**
 * True only when an error is a definite pre-commit rejection (application HttpError or
 * explicit PostgreSQL/Prisma statement rejection). Transport/timeout/unknown errors leave
 * the DB commit outcome uncertain, so uploaded blobs must be kept conservatively and
 * left to `lib/fileCleanup.ts` if genuinely orphaned.
 */
export function isDefinitePreCommitRejection(err: unknown): boolean {
  if (err instanceof HttpError) return true
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return (
      err.code === 'P2000'
      || err.code === 'P2002'
      || err.code === 'P2003'
      || err.code === 'P2004'
      || err.code === 'P2011'
      || err.code === 'P2014'
      || err.code === 'P2025'
    )
  }
  return false
}

/**
 * Conservatively delete ONLY uploaded blobs confirmed unreferenced in BOTH
 * `SupportTicketAttachment` and active `StoredObject`.
 * Never throws: if reference verification fails (transient DB / pool error),
 * all uploaded objects are conservatively preserved with a structured warning
 * so committed attachments are never damaged (`lib/fileCleanup.ts` reclaims orphans).
 */
export async function discardUnrecorded(uploads: UploadedImage[]): Promise<void> {
  if (uploads.length === 0) return
  const keys = uploads.map((u) => u.objectKey)
  try {
    const [recordedAttachments, recordedObjects] = await Promise.all([
      prisma.supportTicketAttachment.findMany({
        where: { objectKey: { in: keys } },
        select: { objectKey: true },
      }),
      prisma.storedObject.findMany({
        where: { objectKey: { in: keys }, status: { not: 'deleted' } },
        select: { objectKey: true },
      }),
    ])
    const keep = new Set([
      ...recordedAttachments.map((r) => r.objectKey),
      ...recordedObjects.map((r) => r.objectKey),
    ])
    await discardUploads(uploads.filter((u) => !keep.has(u.objectKey)))
  } catch (err) {
    logger.warn(
      { err, objectKeys: keys },
      'support attachment reference verification failed; conservatively preserving uploaded objects',
    )
  }
}

/**
 * Clean up uploads after a transaction error ONLY when the rejection definitely
 * occurred pre-commit; unknown commit outcomes preserve blobs conservatively.
 */
export async function discardUploadsOnPreCommitError(uploads: UploadedImage[], err: unknown): Promise<void> {
  if (uploads.length === 0) return
  if (!isDefinitePreCommitRejection(err)) {
    logger.warn(
      { err, objectKeys: uploads.map((u) => u.objectKey) },
      'support attachment transaction outcome unknown; conservatively preserving uploaded objects',
    )
    return
  }
  await discardUnrecorded(uploads)
}

export async function recordAttachments(
  tx: Prisma.TransactionClient,
  ticketId: number,
  messageId: number,
  images: UploadedImage[],
) {
  for (const image of images) {
    const stored = await registerStoredObject({
      providerConfigId: image.providerConfigId,
      bucketRole: 'private',
      objectKey: image.objectKey,
      size: image.buffer.length,
      checksum: image.sha256,
      mimeType: image.mimeType,
      source: 'support_attachment',
      sourceId: ticketId,
      client: tx,
    })
    await tx.supportTicketAttachment.create({
      data: {
        ticketId,
        messageId,
        storedObjectId: stored.id,
        objectKey: image.objectKey,
        mimeType: image.mimeType,
        size: image.buffer.length,
      },
    })
  }
}

/** Streams an already-authorized attachment; images passed structure validation, so inline is safe. */
export async function sendAttachment(
  res: Response,
  attachment: { objectKey: string; mimeType: string; storedObject: { providerConfigId: number | null } },
) {
  const storage = await getDeliveryStorageForProvider(attachment.storedObject.providerConfigId)
  const stream = await storage.getObjectStream(attachment.objectKey)
  if (!stream) throw notFound('附件不存在')
  res.setHeader('Content-Type', attachment.mimeType)
  res.setHeader('Content-Disposition', 'inline')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'private, no-store')
  stream.on('error', (err) => {
    logger.warn({ err, objectKey: attachment.objectKey }, 'support attachment stream failed')
    res.destroy(err)
  })
  stream.pipe(res)
}
