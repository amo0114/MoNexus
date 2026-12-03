import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { inventoryImportPayloadSchema, INVENTORY_IMPORT_MAX_ITEM_LENGTH, INVENTORY_IMPORT_MAX_ROWS,
  INVENTORY_IMPORT_MAX_TOTAL_LENGTH } from '../lib/inventoryImport.js'
import { offsetDateTimeSchema, urlSchema, utcDateTimeSchema } from '../lib/schemaFormats.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { validate } from '../middlewares/validate.js'
import { createProductSchema, updateProductSchema } from '../modules/admin/schema.js'
import { CONTENT_FIELDS } from '../modules/catalog/contentCopilot/constants.js'
import { merchantContentSuggestionSchema } from '../modules/catalog/contentCopilot/schema.js'
import { createPackageSchema, updatePackageSchema } from '../modules/merchandising/promotions/schema.js'
import { createMerchantProductSchema, deliverFulfillmentSchema, updateMerchantProductSchema } from '../modules/merchant/schema.js'
import { idempotencyKeySchema } from '../modules/orders/schema.js'
import { listProductsQuerySchema } from '../modules/products/schema.js'
import { eventBatchSchema } from '../modules/recommendationEvents/schema.js'

describe('Zod v4 validation', () => {
  it('rejects oversized arrays before validating elements', () => {
    const validateElement = vi.fn(() => false)
    const schema = z.array(z.string().refine(validateElement)).max(2)
    expect(schema.safeParse(['first', 'second', 'third']).error?.issues).toMatchObject([
      { code: 'too_big', origin: 'array', maximum: 2, path: [] },
    ])
    expect(validateElement).not.toHaveBeenCalled()
    expect(schema.safeParse(['first', 'second']).error?.issues).toHaveLength(2)
    expect(validateElement).toHaveBeenCalledTimes(2)

    const events = Array.from({ length: 13 }, () => ({ type: 'unknown', productId: 0 }))
    expect(eventBatchSchema.safeParse({ listToken: 'list', visitorId: '00000000-0000-4000-8000-000000000001', events })
      .error?.issues).toMatchObject([{ code: 'too_big', maximum: 12, path: ['events'] }])
  })

  it('returns scoped middleware fields and unscoped errors from direct parsing', async () => {
    const app = express()
    app.use(express.json())
    const body = z.object({ rows: z.array(z.object({ value: z.string().min(1, 'empty') })).max(2) }).strict()
    const params = z.object({ id: z.coerce.number().positive('positive id') })
    const query = z.object({ page: z.coerce.number().positive('positive page') })
    app.post('/scoped/:id', validate({ body, params, query }), (_req, res) => { res.sendStatus(204) })
    app.post('/direct', (req, res) => { res.json(body.parse(req.body)) })
    app.use(errorHandler)

    const invalidBody = { rows: [{ value: '' }] }
    const scoped = await request(app).post('/scoped/0?page=0').send(invalidBody).expect(400)
    expect(scoped.body).toEqual({ error: {
      code: 'VALIDATION_ERROR', message: '参数校验失败', details: [
        { field: 'body.rows.0.value', message: 'empty' },
        { field: 'params.id', message: 'positive id' },
        { field: 'query.page', message: 'positive page' },
      ],
    } })
    const direct = await request(app).post('/direct').send(invalidBody).expect(400)
    expect(direct.body).toEqual({ error: {
      code: 'VALIDATION_ERROR', message: '参数校验失败', details: [{ field: 'rows.0.value', message: 'empty' }],
    } })
    const unknown = await request(app).post('/scoped/1?page=1').send({ rows: [], unexpected: true }).expect(400)
    expect(unknown.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'body' }] })
  })

  it('preserves product boolean defaults and explicit query flags', () => {
    expect(listProductsQuerySchema.parse({})).toMatchObject({ inStock: false, instant: false, affordable: false })
    expect(listProductsQuerySchema.parse({ inStock: '1', instant: 'true', affordable: '0', page: '2' }))
      .toMatchObject({ inStock: true, instant: true, affordable: false, page: 2 })
    expect(listProductsQuerySchema.parse({ inStock: 'false' }).inStock).toBe(false)
    expect(listProductsQuerySchema.safeParse({ inStock: 'yes' }).error?.issues).toMatchObject([{ path: ['inStock'] }])
  })

  it('keeps create defaults out of product and promotion PATCH payloads', () => {
    const product = { name: 'name', price: 20, categoryId: 1 }
    const defaults = { icon: 'package', deliveryMode: 'instant_inventory' }
    expect(createProductSchema.parse(product)).toMatchObject(defaults)
    expect(createMerchantProductSchema.parse(product)).toMatchObject(defaults)
    expect(updateProductSchema.parse({ price: 20 })).toEqual({ price: 20 })
    expect(updateMerchantProductSchema.parse({ price: 20 })).toEqual({ price: 20 })
    expect(createPackageSchema.parse({ code: 'basic', label: 'Basic', placement: 'category_sponsored', durationDays: 1, pricePoints: 20 }))
      .toMatchObject({ description: '', sortOrder: 0 })
    expect(updatePackageSchema.parse({ label: 'Edited' })).toEqual({ label: 'Edited' })
  })

  it('preserves UUID-shaped IDs, timestamp inputs, URL strings and delivery records', () => {
    expect(idempotencyKeySchema.parse('00000000-0000-0000-0000-000000000001'))
      .toBe('00000000-0000-0000-0000-000000000001')
    expect(idempotencyKeySchema.safeParse('invalid').success).toBe(false)
    expect(utcDateTimeSchema.parse('2026-12-02T12:30Z')).toBe('2026-12-02T12:30Z')
    expect(offsetDateTimeSchema.parse('2026-12-02T12:30:00+0800')).toBe('2026-12-02T12:30:00+0800')
    expect(offsetDateTimeSchema.safeParse('2026-02-30T12:30:00+08:00').success).toBe(false)
    expect(urlSchema.parse(' https://example.invalid ')).toBe(' https://example.invalid ')
    expect(deliverFulfillmentSchema.parse({ structuredValues: { login: 'account' } }))
      .toEqual({ structuredValues: { login: 'account' } })
  })

  it('preserves the inventory row and total length issue paths and messages', () => {
    expect(inventoryImportPayloadSchema.safeParse({ text: 'key', items: Array(INVENTORY_IMPORT_MAX_ROWS).fill('key') })
      .error?.issues).toMatchObject([{
        code: 'too_big', origin: 'array', maximum: INVENTORY_IMPORT_MAX_ROWS, path: ['items'],
        message: `单次最多导入 ${INVENTORY_IMPORT_MAX_ROWS} 条库存`,
      }])

    const items = Array(INVENTORY_IMPORT_MAX_TOTAL_LENGTH / INVENTORY_IMPORT_MAX_ITEM_LENGTH + 1)
      .fill('x'.repeat(INVENTORY_IMPORT_MAX_ITEM_LENGTH))
    expect(inventoryImportPayloadSchema.safeParse({ items }).error?.issues).toMatchObject([{
      code: 'too_big', origin: 'string', maximum: INVENTORY_IMPORT_MAX_TOTAL_LENGTH, path: [],
      message: `单次库存内容总长度不能超过 ${INVENTORY_IMPORT_MAX_TOTAL_LENGTH} 个字符`,
    }])
  })

  it('accepts all supported copilot fields and bounds targetFields before parsing elements', () => {
    const input = { expectedContentVersion: 1, targetFields: CONTENT_FIELDS }
    expect(merchantContentSuggestionSchema.parse(input)).toEqual(input)
    const oversized = { ...input, targetFields: [...CONTENT_FIELDS, 'unknown'] }
    expect(merchantContentSuggestionSchema.safeParse(oversized).error?.issues).toMatchObject([
      { code: 'too_big', maximum: CONTENT_FIELDS.length, path: ['targetFields'] },
    ])
    expect(merchantContentSuggestionSchema.safeParse({ ...input, targetFields: [CONTENT_FIELDS[0], CONTENT_FIELDS[0]] })
      .error?.issues).toMatchObject([{ code: 'custom', path: ['targetFields'], message: 'targetFields 不能重复' }])
  })
})
