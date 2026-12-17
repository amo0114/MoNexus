import { describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { app } from '../app.js'
import { prisma } from '../lib/prisma.js'

describe('Health endpoints', () => {
  describe('GET /api/health/live', () => {
    it('always returns 200 with liveness payload', async () => {
      const res = await request(app).get('/api/health/live').expect(200)

      expect(res.body).toEqual({ status: 'live' })
    })

    it('does not hit the database', async () => {
      const spy = vi.spyOn(prisma, '$queryRaw')

      try {
        await request(app).get('/api/health/live').expect(200)
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('GET /api/health/ready', () => {
    it('returns 200 with ready status when DB is reachable', async () => {
      const res = await request(app).get('/api/health/ready').expect(200)

      expect(res.body).toEqual({
        status: 'ready',
        checks: {
          database: 'ok',
          config: 'ok',
          redis: 'disabled',
          notificationRealtime: 'disabled',
        },
        timestamp: expect.any(String),
      })
      expect(Date.parse(res.body.timestamp)).not.toBeNaN()
    })

    it('returns 503 with unready status when DB ping fails', async () => {
      const spy = vi
        .spyOn(prisma, '$queryRaw')
        .mockRejectedValueOnce(new Error('synthetic diagnostic that must not appear in health response'))

      try {
        const res = await request(app).get('/api/health/ready').expect('Cache-Control', 'no-store').expect(503)

        expect(res.body).toEqual({
          status: 'unready',
          checks: {
            database: 'fail',
            config: 'ok',
            redis: 'disabled',
            notificationRealtime: 'disabled',
          },
          timestamp: expect.any(String),
          error: 'database_unavailable',
        })
        expect(Date.parse(res.body.timestamp)).not.toBeNaN()
        expect(res.text).not.toContain('synthetic diagnostic')
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('GET /api/health (legacy alias)', () => {
    it('behaves as /live and returns 200', async () => {
      const res = await request(app).get('/api/health').expect(200)

      expect(res.body).toEqual({ status: 'live' })
    })

    it('does not hit the database', async () => {
      const spy = vi.spyOn(prisma, '$queryRaw')

      try {
        await request(app).get('/api/health').expect(200)
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })
  })
})
