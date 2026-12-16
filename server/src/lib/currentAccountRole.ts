import type { Prisma } from '@prisma/client'
import { unauthenticated } from './httpError.js'
import { prisma } from './prisma.js'

/** Use the current role, not a potentially older claim carried by an access token.
 * When called in a write transaction, keep the role stable through its commit.
 */
export async function currentAccountRole(userId: number, tx?: Prisma.TransactionClient): Promise<string> {
  const user = tx
    ? (await tx.$queryRaw<Array<{ role: string }>>`
        SELECT "role" FROM "User" WHERE "id" = ${userId} FOR SHARE`)[0]
    : await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  if (!user) throw unauthenticated('当前账号不可用')
  return user.role
}
