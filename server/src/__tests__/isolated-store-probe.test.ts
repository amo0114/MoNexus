import { randomBytes, randomUUID } from 'node:crypto'
import { type Server } from 'node:http'
import express from 'express'
import { describe, expect, it } from 'vitest'
import { app } from '../app.js'
import { probeIsolatedStore, storeProbeScopeHeader } from '../lib/isolatedStoreProbe.js'
import { prisma } from '../lib/prisma.js'
import { httpRequestsTotal } from '../lib/metrics.js'
import { createTestUser, createTestProduct, loginAs } from './helpers.js'

async function listen(scope?: string) {
  const paths: Array<[string, string, boolean]> = []
  const wrapper = express()
  wrapper.use((req, res, next) => {
    paths.push([req.method, req.path, Boolean(req.headers.authorization)])
    if (scope) res.set(storeProbeScopeHeader, scope)
    next()
  }, app)
  const server = await new Promise<Server>((resolve) => {
    const binding = wrapper.listen(0, '127.0.0.1', () => resolve(binding))
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing isolated loopback binding')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    paths,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
}

async function seedExistingOrder(userId: number) {
  const pricePolicy = await prisma.rechargePricePolicy.create({ data: {
    code: 'smoke-preexisting', version: 1, currency: 'CNY', currencyScale: 2, pointsNumerator: 1n,
    pointsDenominator: 1n, minAmountMinor: 100n, maxAmountMinor: 10_000n, amountStepMinor: 100n,
    dailyLimitMinor: 10_000n, monthlyLimitMinor: 50_000n, limitTimeZone: 'Asia/Shanghai',
    status: 'draft', effectiveAt: new Date(),
  } })
  const fields = {
    userId, pricePolicyId: pricePolicy.id, provider: 'simulator', paymentMethod: 'redirect',
    providerAccountKey: 'isolated-fixture', capabilityVersion: 'isolated-v1', capabilityDigest: 'a'.repeat(64),
    currency: 'CNY', amountMinor: 1000n, effectiveMinAmountMinor: 100n, effectiveMaxAmountMinor: 10_000n,
    basePoints: 1000n, bonusPoints: 0n, totalPoints: 1000n, amountSource: 'custom',
    expiresAt: new Date(Date.now() + 60_000),
  }
  const quote = await prisma.rechargeQuote.create({ data: fields })
  return prisma.rechargeOrder.create({ data: {
    ...fields, quoteId: quote.id, pricePolicyCode: pricePolicy.code, pricePolicyVersion: pricePolicy.version,
    pointsNumerator: 1n, pointsDenominator: 1n, roundingMode: 'HALF_EVEN', currencyScale: 2,
    disclosureVersion: 'fixture-only', status: 'created',
  } })
}

describe('disposable storefront read-only smoke', () => {
  it('checks a synthetic signed-in buyer, public product, and an existing order without creating payment records', async () => {
    const email = 'readonly@monexus-smoke.invalid'
    const { user } = await createTestUser(email)
    const { accessToken } = await loginAs(email, 'testpass123')
    const product = await createTestProduct('烟测上架商品')
    const order = await seedExistingOrder(user.id)
    const beforePoints = await prisma.pointLog.count()
    const scope = randomBytes(16).toString('hex')
    const fixture = await listen(scope)
    try {
      const result = await probeIsolatedStore({
        origin: fixture.origin, scope, accessToken, userId: user.id, productId: product.id, rechargeOrderId: order.id,
      })
      expect(result).toEqual({ ok: true, checks: ['isolation', 'session', 'product', 'existing-order'] })
      expect(fixture.paths).toEqual([
        ['GET', '/api/health/live', false], ['GET', '/api/auth/me', true],
        ['GET', `/api/products/${product.id}`, false], ['GET', `/api/recharge/orders/${order.id}`, true],
      ])
      const metric = await httpRequestsTotal.get()
      expect(metric.values).toEqual(expect.arrayContaining([
        expect.objectContaining({ labels: { method: 'GET', route: '/api/products/:id', status_code: '200' } }),
        expect.objectContaining({ labels: { method: 'GET', route: '/api/recharge/orders/:id', status_code: '200' } }),
      ]))
      expect(await prisma.rechargeOrder.count()).toBe(1)
      expect(await prisma.paymentIntent.count()).toBe(0)
      expect(await prisma.rechargeCredit.count()).toBe(0)
      expect(await prisma.pointLog.count()).toBe(beforePoints)
      expect((await prisma.rechargeOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('created')
    } finally { await fixture.close() }
  })

  it('does not send the fixture token if the service is not marked as disposable', async () => {
    const fixture = await listen()
    try {
      const input = {
        origin: fixture.origin, scope: randomBytes(16).toString('hex'), accessToken: randomBytes(32).toString('hex'),
        userId: 1, productId: 1, rechargeOrderId: randomUUID(),
      }
      expect(await probeIsolatedStore({ ...input, origin: 'https://store.example.invalid' }))
        .toEqual({ ok: false, stage: 'configuration', failure: 'invalid_fixture' })
      expect(await probeIsolatedStore(input)).toEqual({ ok: false, stage: 'isolation', failure: 'scope_missing' })
      expect(fixture.paths).toEqual([['GET', '/api/health/live', false]])
    } finally { await fixture.close() }
  })
})
