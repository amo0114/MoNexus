import type { NextFunction, Request, Response } from 'express'
import { sendAttachment, validateImages } from './attachments.js'
import { requestKey, ticketNo } from './controller.js'
import * as csDutyState from './csDutyState.js'
import * as csPresenceService from './csPresenceService.js'
import * as csTeamPolicy from './csTeamPolicy.js'
import * as members from './merchantMembers.js'
import * as readState from './readState.js'
import * as tickets from './merchantTickets.js'
import { prisma } from '../../lib/prisma.js'
import { getMerchantStaffCsSummary, readMerchantCsConfig } from '../merchantCustomerService/index.js'

type Handler = (req: Request, res: Response) => Promise<unknown>
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next)
}
const member = members.memberOf
const files = (req: Request) => validateImages(req.files as Express.Multer.File[] | undefined)

export const join = handle(async (req, res) => {
  res.json(await members.acceptInvite(req.user!.userId, req.body.token))
})

export const self = handle(async (_req, res) => {
  const m = member(res)
  const [csConfig, duty] = await Promise.all([
    readMerchantCsConfig(prisma, m.merchantId),
    csDutyState.readMemberDutyState(prisma, m),
  ])
  res.json({
    merchantId: m.merchantId,
    merchantName: m.merchantName,
    memberRole: m.memberRole,
    canWrite: m.canWrite,
    canManageTeamPolicy: m.canManageTeamPolicy,
    sharedReadEnabled: csConfig.staffSharedReadEnabled,
    dutyStatus: duty.dutyStatus,
    dutyStatusVersion: duty.version,
    dutyTenureKey: duty.dutyTenureKey,
    dutyStatusUpdatedAt: duty.statusUpdatedAt ? duty.statusUpdatedAt.toISOString() : null,
  })
})

export const updateDutyStatus = handle(async (req, res) => {
  res.json(await csDutyState.updateMemberDutyStatus(member(res), req.body))
})

export const presenceHeartbeat = handle(async (req, res) => {
  res.json(await csPresenceService.heartbeatMerchantPresence(member(res), req.user?.sid, req.body))
})

export const presenceRelease = handle(async (req, res) => {
  res.json(await csPresenceService.releaseMerchantPresence(member(res), req.user?.sid, req.body))
})

export const presence = handle(async (_req, res) => {
  res.json(await csPresenceService.getMerchantPresenceView(member(res)))
})

export const teamSettings = handle(async (_req, res) => {
  res.json(await csTeamPolicy.getMerchantCsTeamSettings(member(res)))
})

export const updateSharedRead = handle(async (req, res) => {
  res.json(await csTeamPolicy.updateMerchantSharedRead(member(res), req.body))
})

export const unreadSummary = handle(async (_req, res) => {
  res.json(await readState.getMerchantUnreadSummary(member(res)))
})

export const customerServiceSummary = handle(async (_req, res) => {
  res.json(await getMerchantStaffCsSummary(member(res).merchantId))
})

export const list = handle(async (req, res) => {
  res.json(await tickets.listForMember(member(res), req.query as never))
})

export const assignable = handle(async (_req, res) => {
  res.json({ items: await members.assignableMembers(member(res)) })
})

export const detail = handle(async (req, res) => {
  const afterMessageId = (req.query as { afterMessageId?: number }).afterMessageId
  res.json(await tickets.getForMember(member(res), ticketNo(req), afterMessageId))
})

export const claim = handle(async (req, res) => {
  res.json(
    await tickets.claimAsMember(
      member(res),
      ticketNo(req),
      Boolean((req.body as { takeover?: boolean } | undefined)?.takeover),
    ),
  )
})

export const release = handle(async (req, res) => {
  res.json(await tickets.releaseAsMember(member(res), ticketNo(req)))
})

export const markRead = handle(async (req, res) => {
  const body = req.body as { lastReadMessageId: number; publicReceiptMessageId?: number; publicReceiptEpoch?: string }
  res.json(
    await readState.markMerchantTicketRead(
      member(res),
      ticketNo(req),
      body.lastReadMessageId,
      body.publicReceiptMessageId,
      body.publicReceiptEpoch,
    ),
  )
})

export const attachment = handle(async (req, res) => {
  const found = await tickets.findMemberAttachment(member(res), ticketNo(req), req.params.attachmentId as unknown as number)
  await sendAttachment(res, found)
})

export const reply = handle(async (req, res) => {
  const key = requestKey(req)
  res.json(await tickets.replyAsMember(member(res), ticketNo(req), req.body, files(req), key))
})

export const assign = handle(async (req, res) => {
  res.json(await tickets.assignAsMember(member(res), ticketNo(req), req.body.assigneeUserId))
})

export const resolve = handle(async (req, res) => {
  res.json(await tickets.resolveAsMember(member(res), ticketNo(req), req.body.note))
})

export const close = handle(async (req, res) => {
  res.json(await tickets.closeAsMember(member(res), ticketNo(req), req.body.reason))
})

export const escalate = handle(async (req, res) => {
  res.json(await tickets.escalateAsMember(member(res), ticketNo(req)))
})

export const staff = handle(async (_req, res) => {
  res.json(await members.listStaff(member(res)))
})

export const createInvite = handle(async (_req, res) => {
  res.status(201).json(await members.createInvite(member(res)))
})

export const revokeInvite = handle(async (req, res) => {
  await members.revokeInvite(member(res), req.params.inviteId as unknown as number)
  res.status(204).end()
})

export const removeStaff = handle(async (req, res) => {
  await members.removeStaff(member(res), req.params.staffId as unknown as number)
  res.status(204).end()
})

export const leave = handle(async (_req, res) => {
  await members.leaveShop(member(res))
  res.status(204).end()
})
