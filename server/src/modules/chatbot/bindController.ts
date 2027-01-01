import type { Request, Response, NextFunction } from 'express'
import { badRequest } from '../../lib/httpError.js'
import * as botService from './service.js'

const WEB_ALLOWED_PLATFORMS = new Set(['qq', 'telegram'])

function parseWebPlatform(raw: unknown): string {
  if (raw == null || raw === '') return 'qq'
  const p = String(raw).trim().toLowerCase()
  if (!WEB_ALLOWED_PLATFORMS.has(p)) throw badRequest('不支持的聊天平台')
  return p
}

export async function status(req: Request, res: Response, next: NextFunction) {
  try {
    const requested = req.query.platform ? parseWebPlatform(req.query.platform) : 'qq'
    const all = await botService.getAllBindings(req.user!.userId)
    const byPlatform = Object.fromEntries(
      all.map(b => [b.platform, { bound: true, platform: b.platform, platformId: b.platformId, boundAt: b.createdAt }]),
    )
    const primary = all.find(b => b.platform === requested) ?? null
    res.json({
      bound: Boolean(primary),
      platform: primary?.platform ?? null,
      platformId: primary?.platformId ?? null,
      boundAt: primary?.createdAt ?? null,
      bindings: {
        qq: byPlatform.qq ?? { bound: false, platform: 'qq', platformId: null, boundAt: null },
        telegram: byPlatform.telegram ?? { bound: false, platform: 'telegram', platformId: null, boundAt: null },
      },
    })
  } catch (err) {
    next(err)
  }
}

export async function remove(req: Request, res: Response, next: NextFunction) {
  try {
    const platform = parseWebPlatform(req.query.platform ?? req.body?.platform)
    const result = await botService.unbind(req.user!.userId, platform)
    res.json({ unbound: true, ...result })
  } catch (err) {
    next(err)
  }
}
