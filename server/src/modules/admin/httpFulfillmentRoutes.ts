import { Router } from 'express'
import { z } from 'zod'
import { badRequest } from '../../lib/httpError.js'
import { HTTP_PROVIDER_PATTERN, HTTP_SLUG_PATTERN } from '../../lib/httpFulfillment.js'
import { validate } from '../../middlewares/validate.js'
import { httpFulfillmentCredentialsSchema, httpFulfillmentSettingsSchema } from '../fulfillment/http/schema.js'
import { requestKey } from '../governance/common.js'
import {
  getHttpFulfillmentInstance, getHttpFulfillmentRevision, listHttpFulfillmentInstances, listHttpFulfillmentRevisions,
  probeHttpFulfillmentDraft, runHttpFulfillmentCommand,
} from './httpFulfillmentAdmin.js'
import { integrationProbeLimiter, integrationVersion } from './integrationControls.js'

const id = z.string().regex(HTTP_PROVIDER_PATTERN)
const revisionId = z.string().uuid()
const params = z.object({ id }).strict()
const page = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).strict()
const expected = z.object({ expectedVersion: integrationVersion }).strict()
const rotate = expected.extend({ keyId: httpFulfillmentSettingsSchema.shape.keyId, credentials: httpFulfillmentCredentialsSchema })
const draft = expected.extend({ settings: httpFulfillmentSettingsSchema, credentials: httpFulfillmentCredentialsSchema.optional() })
const create = z.object({
  slug: z.string().regex(HTTP_SLUG_PATTERN), settings: httpFulfillmentSettingsSchema, credentials: httpFulfillmentCredentialsSchema,
}).strict()

function parseIdempotencyKey(value: string | undefined) {
  const parsed = requestKey.safeParse(value)
  if (!parsed.success) throw badRequest('需要有效的 Idempotency-Key')
  return parsed.data
}

export const httpFulfillmentRoutes = Router()
httpFulfillmentRoutes.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
httpFulfillmentRoutes.get('/', validate({ query: page.extend({ cursor: id.optional() }) }), async (req, res, next) => {
  try {
    const { cursor, limit } = req.query as unknown as { cursor?: string; limit: number }
    res.json(await listHttpFulfillmentInstances(cursor, limit))
  } catch (err) { next(err) }
})
httpFulfillmentRoutes.get('/:id', validate({ params }), async (req, res, next) => {
  try { res.json(await getHttpFulfillmentInstance(req.params.id as string)) } catch (err) { next(err) }
})
httpFulfillmentRoutes.get('/:id/revisions', validate({ params, query: page.extend({ cursor: revisionId.optional() }) }), async (req, res, next) => {
  try {
    const { cursor, limit } = req.query as unknown as { cursor?: string; limit: number }
    res.json(await listHttpFulfillmentRevisions(req.params.id as string, cursor, limit))
  } catch (err) { next(err) }
})
httpFulfillmentRoutes.get('/:id/revisions/:revisionId', validate({ params: params.extend({ revisionId }) }), async (req, res, next) => {
  try { res.json(await getHttpFulfillmentRevision(req.params.id as string, req.params.revisionId as string)) } catch (err) { next(err) }
})
httpFulfillmentRoutes.post('/', validate(create), async (req, res, next) => {
  try {
    const { slug, ...input } = req.body as z.infer<typeof create>
    const result = await runHttpFulfillmentCommand(req.user!.userId, parseIdempotencyKey(req.get('Idempotency-Key')), 'http_' + slug, { action: 'create', input })
    res.status(201).json(result)
  } catch (err) { next(err) }
})
httpFulfillmentRoutes.post('/:id/probe', integrationProbeLimiter, validate({ params, body: expected }), async (req, res, next) => {
  try { res.json(await probeHttpFulfillmentDraft(req.user!.userId, req.params.id as string, req.body.expectedVersion)) } catch (err) { next(err) }
})
for (const { method, action, body } of [
  { method: 'put', action: 'draft', body: draft },
  { method: 'post', action: 'rotate-secret', body: rotate },
  { method: 'post', action: 'activate', body: expected },
  { method: 'put', action: 'intake', body: expected.extend({ enabled: z.boolean() }) },
  { method: 'post', action: 'rewrap', body: expected },
] as const) {
  httpFulfillmentRoutes[method](`/:id/${action}`, validate({ params, body }), async (req, res, next) => {
    try {
      const result = await runHttpFulfillmentCommand(req.user!.userId, parseIdempotencyKey(req.get('Idempotency-Key')), req.params.id as string, { action, input: req.body })
      res.json(result)
    } catch (err) { next(err) }
  })
}
