import { createHash, randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { Prisma } from '@prisma/client'
import multer, { MulterError } from 'multer'
import { badRequest, notFound } from '../../lib/httpError.js'
import { detectImageMime, validateImageStructure } from '../../lib/imageStructure.js'
import { logger } from '../../lib/logger.js'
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
