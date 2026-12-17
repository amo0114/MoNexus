import type { StoredObject } from '@prisma/client'
import { prisma } from '../prisma.js'
import { type StorageAdapter } from '../storage/index.js'
import { getReadPublicStorage } from '../storage/runtime.js'
import { registerStoredObject } from '../storage/storedObjectRegistry.js'
import { hashKey } from '../storage/types.js'
import { renderCoverPreview } from './coverPreviewImage.js'

const MAX_SOURCE_BYTES = 5 * 1024 * 1024
const MAX_URL_BYTES = 1800
const COVER_SOURCE = 'catalog_cover_preview'
type StoredImage = Pick<StoredObject, 'id' | 'objectKey' | 'providerConfigId' | 'bucketRole' | 'status' | 'source' | 'size' | 'mimeType'>

function canPreview(row: StoredImage) {
  return row.bucketRole === 'public' && row.status === 'active' && row.source === 'upload_image' &&
    row.size != null && row.size > 0 && row.size <= MAX_SOURCE_BYTES &&
    /^[a-f0-9]{32}\.(?:png|jpe?g|webp)$/.test(row.objectKey) &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(row.mimeType ?? '')
}

function isStablePublicUrl(value: string) {
  if (Buffer.byteLength(value) > MAX_URL_BYTES) return false
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

export async function putStoreCoverPreview(
  row: StoredImage,
  storage: StorageAdapter,
  source: Buffer,
) {
  if (!canPreview(row) || row.size !== source.length) return false
  const originalUrl = storage.publicUrlForKey?.(row.objectKey)
  if (!originalUrl || !isStablePublicUrl(originalUrl)) return false
  const existing = await prisma.productCoverPreview.findUnique({
    where: { originalUrl },
    select: { previewObject: { select: { status: true } } },
  })
  if (existing?.previewObject.status === 'active') return true

  const bytes = await renderCoverPreview(source, row.mimeType!)
  if (!bytes) return false
  // Serving is through the existing public bucket. Identical previews can
  // share an object; it must not be deleted on a racing metadata failure.
  const preview = await storage.putAtKey(`store-cover-v1-${hashKey(bytes, 'webp')}`, bytes, 'image/webp')
  if (!isStablePublicUrl(preview.url)) return false
  await prisma.$transaction(async (tx) => {
    const object = await registerStoredObject({
      providerConfigId: row.providerConfigId,
      bucketRole: 'public',
      objectKey: preview.key,
      source: COVER_SOURCE,
      size: bytes.length,
      mimeType: 'image/webp',
      client: tx,
    })
    const values = { previewUrl: preview.url, originalObjectId: row.id, previewObjectId: object.id }
    await tx.productCoverPreview.upsert({
      where: { originalUrl }, create: { originalUrl, ...values }, update: values,
    })
  })
  return true
}

/** Building block for an explicitly approved batch. There is no public API,
 * timer, or automatic backfill and the only read is a registered public key.
 */
export async function prepareRegisteredStoreCover(objectId: number) {
  const row = await prisma.storedObject.findUnique({ where: { id: objectId } })
  if (!row || !canPreview(row)) return false
  const adapter = await getReadPublicStorage(row.providerConfigId)
  const blob = await adapter.get(row.objectKey)
  if (!blob || blob.mimeType !== row.mimeType) return false
  return putStoreCoverPreview(row, adapter, blob.buffer)
}

/** Only called for already-visible products at the existing list hydration boundary. */
export async function loadStoreCoverPreviews(items: ReadonlyArray<{ imageUrl?: string | null; images?: readonly string[] }>) {
  const urls = [...new Set(items.map(item => item.images?.[0] || item.imageUrl)
    .filter((url): url is string => typeof url === 'string' && isStablePublicUrl(url)))]
  if (!urls.length) return new Map<string, string>()

  try {
    const rows = await prisma.productCoverPreview.findMany({
      where: {
        originalUrl: { in: urls },
        originalObject: { bucketRole: 'public', source: 'upload_image', status: 'active' },
        previewObject: { bucketRole: 'public', source: COVER_SOURCE, status: 'active' },
      },
      select: { originalUrl: true, previewUrl: true },
    })
    return new Map(rows.filter(row => isStablePublicUrl(row.previewUrl)).map(row => [row.originalUrl, row.previewUrl]))
  } catch {
    // Optional optimization: keep using visible original covers.
    return new Map<string, string>()
  }
}
