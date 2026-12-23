import { PrismaClient } from '@prisma/client'

export const prisma = new PrismaClient(
  process.env.VITEST === 'true'
    ? { log: [{ emit: 'event', level: 'query' }] }
    : undefined,
)
