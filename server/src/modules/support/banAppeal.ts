import type { NextFunction, Request, Response } from 'express'
import { config } from '../../config/index.js'
import { businessNumber } from '../../lib/businessNumber.js'
import { conflict, HttpError, notFound, unauthenticated } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import { getMailer } from '../../lib/mailer/index.js'
import { renderMail } from '../../lib/mailer/templates/index.js'
import { prisma } from '../../lib/prisma.js'
import { effectiveBanById, findLiveBanAppealToken } from '../auth/banAppealToken.js'
import {
  discardUnrecorded,
  discardUploadsOnPreCommitError,
  recordAttachments,
  uploadImages,
  type ValidImage,
} from './attachments.js'
import { contentHash, idempotencyReused } from './core.js'
import { BAN_APPEAL_CATEGORY, FIRST_RESPONSE_MS } from './schema.js'
import { getMyTicket } from './tickets.js'

export type BanAppealContext = { userId: number; banId: string }

/**
 * The appeal token is the only credential on /api/ban-appeal. It resolves to the
 * user it was issued to and that user's currently effective ban, nothing else.
 */
export async function requireBanAppealToken(req: Request, res: Response, next: NextFunction) {
  try {
    const raw = req.header('X-Ban-Appeal-Token')
    const token = raw ? await findLiveBanAppealToken(raw) : null
    if (!token) throw unauthenticated('申诉凭证无效或已过期，请重新登录')
    // Pinned to the issuing ban: a release followed by a new ban needs a fresh login.
    const ban = await effectiveBanById(token.userId, token.accountBanId)
    if (!ban) throw new HttpError(409, 'BAN_NOT_EFFECTIVE', '账号已解封，请重新登录')
    res.locals.banAppeal = { userId: token.userId, banId: ban.id } satisfies BanAppealContext
    next()
  } catch (err) {
    next(err)
  }
}

async function appealTicketNo(ctx: BanAppealContext) {
  const ticket = await prisma.supportTicket.findUnique({ where: { accountBanId: ctx.banId }, select: { ticketNo: true } })
  return ticket?.ticketNo ?? null
}

/** Category code and dates only: the internal reason and the acting admin stay hidden. */
export async function getOverview(ctx: BanAppealContext) {
  const ban = await prisma.accountBan.findUniqueOrThrow({ where: { id: ctx.banId } })
  const ticketNo = await appealTicketNo(ctx)
  return {
    ban: { id: ban.id, reasonCode: ban.reasonCode, startsAt: ban.startsAt ?? ban.createdAt, expiresAt: ban.expiresAt },
    appeal: ticketNo ? await getMyTicket(ctx.userId, ticketNo) : null,
  }
}

export async function requireAppealTicketNo(ctx: BanAppealContext) {
  const ticketNo = await appealTicketNo(ctx)
  if (!ticketNo) throw notFound('申诉不存在')
  return ticketNo
}

export async function createAppeal(ctx: BanAppealContext, body: string, images: ValidImage[], requestKey: string) {
  const { userId, banId } = ctx
  const hash = contentHash({ banId, body, images: images.map((i) => i.sha256) })
  const replayed = await prisma.supportTicket.findUnique({
    where: { requesterUserId_requestKey: { requesterUserId: userId, requestKey } },
  })
  if (replayed) {
    if (replayed.requestHash !== hash) throw idempotencyReused()
    return getMyTicket(userId, replayed.ticketNo)
  }

  const uploads = await uploadImages(images)
  let ticketNo: string
  try {
    ticketNo = await prisma.$transaction(async (tx) => {
      // Same per-requester lock as ordinary tickets, so the replay check and the one-per-ban check cannot race.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support-requester:${userId}`}, 0))`
      const raced = await tx.supportTicket.findUnique({
        where: { requesterUserId_requestKey: { requesterUserId: userId, requestKey } },
      })
      if (raced) {
        if (raced.requestHash !== hash) throw idempotencyReused()
        return raced.ticketNo
      }
      if (await tx.supportTicket.findUnique({ where: { accountBanId: banId }, select: { id: true } }))
        throw conflict('该封禁的申诉已提交，不能重复申诉')
      const now = new Date()
      const ticket = await tx.supportTicket.create({
        data: {
          ticketNo: businessNumber('MNTK', now),
          requesterUserId: userId,
          requesterRole: 'user',
          category: BAN_APPEAL_CATEGORY,
          subject: '封禁申诉',
          accountBanId: banId,
          firstResponseDueAt: new Date(now.getTime() + FIRST_RESPONSE_MS),
          lastActivityAt: now,
          lastVisibleActivityAt: now,
          requestKey,
          requestHash: hash,
        },
      })
      const message = await tx.supportTicketMessage.create({
        data: { ticketId: ticket.id, authorUserId: userId, authorRole: 'user', kind: 'message', visibility: 'public', body, createdAt: now },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      return ticket.ticketNo
    })
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    throw err
  }
  await discardUnrecorded(uploads)
  return getMyTicket(userId, ticketNo)
}

/** Sent after the admin command commits; a mail failure never undoes the reply or the outcome. */
export async function sendAppealUpdateMail(ticketNo: string) {
  try {
    const ticket = await prisma.supportTicket.findUniqueOrThrow({
      where: { ticketNo },
      select: { requester: { select: { email: true } } },
    })
    const mailer = await getMailer()
    await mailer.send(
      renderMail('support_ban_appeal_update', { to: ticket.requester.email, ticketNo, loginUrl: `${config.appBaseUrl}/login` }),
    )
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    logger.warn({ ticketNo, failure: typeof code === 'string' ? code : 'UNKNOWN' }, 'ban appeal update email failed')
  }
}
