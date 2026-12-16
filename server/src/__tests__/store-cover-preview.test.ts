import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { staticCoverDimensions } from '../lib/productCatalog/coverPreviewImage.js'
import { prepareRegisteredStoreCover } from '../lib/productCatalog/storeCoverPreview.js'
import { api, authHeader, createTestProduct, createTestUser, loginAs } from './helpers.js'

const hasEncoder = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

describe('first-party product covers', () => {
  it('keeps external URLs in the list without requesting or manufacturing a variant', async () => {
    await createTestUser('external-cover@monexus-smoke.invalid')
    const product = await createTestProduct('普通第三方封面')
    const external = 'https://fixture-cover.example.invalid/image.jpg'
    await prisma.product.update({ where: { id: product.id }, data: { imageUrl: external } })
    const list = await api.get('/api/products').expect(200)
    expect(list.body.items.find((item: { id: number }) => item.id === product.id)).toMatchObject({ imageUrl: external })
    expect(list.body.items.find((item: { id: number }) => item.id === product.id)).not.toHaveProperty('mobileCoverPreviewUrl')
    expect(await prisma.productCoverPreview.count()).toBe(0)
  })

  it.skipIf(!hasEncoder)('stores a useful registered WebP candidate while original listing/desktop/detail URLs retain the original', async () => {
    const email = 'firstparty-cover@monexus-smoke.invalid'
    await createTestUser(email)
    const { accessToken } = await loginAs(email, 'testpass123')
    const product = await createTestProduct('普通上传的店铺封面')
    const image = spawnSync('ffmpeg', [
      '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1500x900',
      '-frames:v', '1', '-threads', '1', '-c:v', 'mjpeg', '-q:v', '2', '-f', 'image2pipe', 'pipe:1',
    ], { maxBuffer: 1024 * 1024 })
    expect(image.status).toBe(0)
    expect(staticCoverDimensions(image.stdout, 'image/jpeg')).toEqual([1500, 900])
    const uploaded = await api.post('/api/uploads/image?variant=store-cover-v1').set(authHeader(accessToken))
      .attach('file', image.stdout, { filename: 'fixture-product-cover.jpeg', contentType: 'image/jpeg' }).expect(200)
    await prisma.product.update({ where: { id: product.id }, data: { imageUrl: uploaded.body.url } })
    const metadata = await prisma.productCoverPreview.findUniqueOrThrow({
      where: { originalUrl: uploaded.body.url }, include: { originalObject: true, previewObject: true },
    })
    expect(metadata.originalObject).toMatchObject({ size: image.stdout.length, source: 'upload_image', bucketRole: 'public' })
    expect(metadata.previewObject).toMatchObject({ source: 'catalog_cover_preview', bucketRole: 'public', mimeType: 'image/webp' })
    expect(metadata.previewObject.size).toBeLessThan(image.stdout.length * 0.8)
    expect(await prepareRegisteredStoreCover(metadata.originalObjectId)).toBe(true)
    expect(await prisma.productCoverPreview.count()).toBe(1)

    const list = await api.get('/api/products').expect(200)
    expect(list.body.items.find((item: { id: number }) => item.id === product.id))
      .toMatchObject({ imageUrl: uploaded.body.url, mobileCoverPreviewUrl: metadata.previewUrl })
    const detail = await api.get(`/api/products/${product.id}`).expect(200)
    expect(detail.body).toMatchObject({ imageUrl: uploaded.body.url })
    expect(detail.body).not.toHaveProperty('mobileCoverPreviewUrl')

    const preview = await api.get(`/api/uploads/${metadata.previewObject.objectKey}`).expect(200)
    expect(staticCoverDimensions(preview.body, 'image/webp')).toEqual([640, 384])
    expect(preview.body.length).toBe(metadata.previewObject.size)
    console.info(`[cover fixture] original=${image.stdout.length} preview=${preview.body.length}`)
  })
})
