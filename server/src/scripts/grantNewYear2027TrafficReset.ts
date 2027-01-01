import '../bootstrap/extensions.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { withActiveFaka } from '../lib/runtimeSettings/fakaBridge.js'
import { prisma } from '../lib/prisma.js'
import { NEWYEAR_2027_PRODUCT_ID } from '../modules/trafficReset/benefits.js'
import {
  dispatchNewYear2027GrantMails,
  FROZEN_NEWYEAR_2027_XBOARD_IDS,
  GrantBatchError,
  grantNewYear2027Snapshot,
  parseAllowedXboardUserIds,
} from '../modules/trafficReset/grantMail.js'

export interface ParsedGrantCliArgs {
  apply: boolean
  sendMail: boolean
  frozenProdSnapshot: boolean
  allowedXboardUserIds: string[]
  expectedCount: number
  requiredProductId: number
}

export function parseGrantCliArgs(argv: string[]): ParsedGrantCliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'dry-run': { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
      'send-mail': { type: 'boolean', default: false },
      'frozen-prod-snapshot': { type: 'boolean', default: false },
      'xboard-ids': { type: 'string' },
      'expected-count': { type: 'string' },
    },
  })
  if (positionals.length > 0) {
    throw new GrantBatchError('UNEXPECTED_POSITIONAL_ARGS')
  }
  if (values['dry-run'] && (values.apply || values['send-mail'])) {
    throw new GrantBatchError('CONFLICTING_DRY_RUN_FLAG')
  }
  if (values['frozen-prod-snapshot'] && values['xboard-ids'] !== undefined) {
    throw new GrantBatchError('CONFLICTING_ALLOWLIST_FLAGS')
  }
  const rawList = values['frozen-prod-snapshot']
    ? [...FROZEN_NEWYEAR_2027_XBOARD_IDS]
    : values['xboard-ids'] !== undefined
      ? values['xboard-ids'].split(',')
      : undefined
  const allowedXboardUserIds = parseAllowedXboardUserIds(rawList)
  const expectedCountRaw = values['expected-count']
  let expectedCount = allowedXboardUserIds.length
  if (expectedCountRaw !== undefined) {
    if (!/^[1-9][0-9]*$/.test(expectedCountRaw)) {
      throw new GrantBatchError('INVALID_EXPECTED_COUNT')
    }
    expectedCount = Number(expectedCountRaw)
  }
  if (values['frozen-prod-snapshot'] && expectedCount !== FROZEN_NEWYEAR_2027_XBOARD_IDS.length) {
    throw new GrantBatchError('EXPECTED_COUNT_MISMATCH')
  }
  return {
    apply: Boolean(values.apply),
    sendMail: Boolean(values['send-mail']),
    frozenProdSnapshot: Boolean(values['frozen-prod-snapshot']),
    allowedXboardUserIds,
    expectedCount,
    requiredProductId: NEWYEAR_2027_PRODUCT_ID,
  }
}

async function main() {
  const parsed = parseGrantCliArgs(process.argv.slice(2))
  const report = await withActiveFaka(async () => {
    const grantReport = await grantNewYear2027Snapshot({
      dryRun: !parsed.apply,
      allowedXboardUserIds: parsed.allowedXboardUserIds,
      expectedCount: parsed.expectedCount,
      requireExactMatch: parsed.apply || parsed.sendMail,
      requiredProductId: parsed.requiredProductId,
    })
    if (parsed.sendMail && grantReport.grantIds.length !== parsed.expectedCount) {
      throw new GrantBatchError('MAIL_BATCH_INCOMPLETE')
    }
    const mailReport = await dispatchNewYear2027GrantMails({
      dryRun: !parsed.sendMail,
      allowedGrantIds: grantReport.grantIds,
      expectedCount: parsed.sendMail ? parsed.expectedCount : undefined,
    })
    return { grantReport, mailReport }
  })
  // Never prints emails or secrets — only numeric IDs, states, and counts.
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .catch(err => {
      const safeCode = err instanceof GrantBatchError
        ? err.code
        : err instanceof Error
          ? err.name
          : 'UNKNOWN_ERROR'
      console.error(`[grantNewYear2027TrafficReset] failed: ${safeCode}`)
      process.exitCode = 1
    })
    .finally(async () => {
      await prisma.$disconnect()
    })
}
