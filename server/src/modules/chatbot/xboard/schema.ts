import { z } from 'zod'

const base = z.object({ platform: z.literal('qq'), platformId: z.string().regex(/^[1-9][0-9]{4,19}$/) })
export const accountsSchema = base.strict()
export const profileSchema = base.extend({ accountLinkId: z.guid().optional() }).strict()
export const selectSchema = base.extend({ accountLinkId: z.guid(), requestId: z.guid() }).strict()

export const resetIntentSchema = base.extend({ accountLinkId: z.guid().optional(), requestId: z.guid() }).strict()
export const resetConfirmSchema = base.extend({ intentId: z.guid(), confirmationCode: z.string().regex(/^[A-Z2-7]{6}$/), requestId: z.guid() }).strict()
export const resetStatusSchema = base.extend({ operationId: z.guid() }).strict()
export const resetIntentStatusSchema = base.extend({ intentId: z.guid() }).strict()
