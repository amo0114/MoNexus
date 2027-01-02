import { config } from '../../config/index.js'
import type {
  ExternalFulfillmentAdapter,
  FulfillmentCommand,
  RemoteObservation,
} from '../../extension-contracts/fulfillment.js'
import { callMediaCore, MediaCoreTransportError } from '../../modules/mediaEntitlements/coreClient.js'
import { MEDIA_PASS_PROVIDER_ID, resolveMediaSku } from '../../modules/mediaEntitlements/skuPolicy.js'

interface CoreFulfillmentResponse {
  kind?: string
  state?: string
  stage?: string
  retryable?: boolean
  reference?: string
  embyUsername?: string
  retryAfterMs?: number
  code?: string
}

function buildNonSecretDeliveryText(sku: string, embyUsername?: string): string {
  const spec = resolveMediaSku(sku)
  const title = spec?.label ?? sku
  const profileUrl = `${config.frontendOrigin.replace(/\/+$/, '')}/profile?tab=assets`
  const botLink = `https://t.me/${config.mediaPass.tgBotUsername.replace(/^@/, '')}`
  const lines = [
    `✅ 已成功开通：${title}`,
    `• Emby 地址：${config.mediaPass.embyPublicUrl}`,
    ...(embyUsername ? [`• Emby 用户名：${embyUsername}`] : []),
    `• 首次观看或重置密码：请前往个人中心「我的媒体服务」设置独立 Emby 密码（${profileUrl}）`,
    `• 存片与到期提醒：在 Telegram 私聊 ${botLink} 绑定同一 MoNexus 邮箱即可自动关联`,
  ]
  return lines.join('\n')
}

function mapCoreResponse(sku: string, res: CoreFulfillmentResponse): RemoteObservation {
  const kind = res.kind
  const ref = typeof res.reference === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(res.reference)
    ? res.reference
    : undefined
  const code = typeof res.code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(res.code)
    ? res.code
    : 'REMOTE_ERROR'

  if (kind === 'succeeded' && ref) {
    const embyUsername = typeof res.embyUsername === 'string' && res.embyUsername.length <= 64
      ? res.embyUsername
      : undefined
    return {
      kind: 'succeeded',
      delivery: {
        content: buildNonSecretDeliveryText(sku, embyUsername),
      },
      evidence: {
        reference: ref,
        ...(embyUsername ? { embyUsername } : {}),
        serviceNamespace: config.mediaPass.namespace,
      },
    }
  }
  if (kind === 'processing') {
    if (res.state === 'needs_manual' || res.retryable === false) {
      return { kind: 'unknown', code, needsReconcile: true }
    }
    const retryAfterMs = typeof res.retryAfterMs === 'number' && res.retryAfterMs >= 5_000 && res.retryAfterMs <= 300_000
      ? Math.trunc(res.retryAfterMs)
      : undefined
    return { kind: 'processing', ...(retryAfterMs ? { retryAfterMs } : {}) }
  }
  if (kind === 'not_found') return { kind: 'not_found' }
  if (kind === 'failed_without_effect' && ref) {
    return { kind: 'failed_without_effect', code, evidence: { reference: ref } }
  }
  if (kind === 'cancelled_before_effect' && ref) {
    return { kind: 'cancelled_before_effect', evidence: { reference: ref } }
  }
  return { kind: 'unknown', code: 'INVALID_RESPONSE' }
}

function mapTransportError(err: unknown): RemoteObservation {
  if (err instanceof MediaCoreTransportError) {
    return { kind: 'unknown', code: err.code }
  }
  return { kind: 'unknown', code: 'MEDIA_CORE_IO_ERROR' }
}

export const mediaPassAdapter: ExternalFulfillmentAdapter = {
  id: MEDIA_PASS_PROVIDER_ID,
  label: '媒体通行证 (Emby / PikPak)',
  isConfigured: () => config.mediaPass.enabled,

  async execute(command: FulfillmentCommand): Promise<RemoteObservation> {
    const monexusUserId = Number(command.input.monexusUserId)
    if (!Number.isInteger(monexusUserId) || monexusUserId <= 0) {
      return { kind: 'failed_without_effect', code: 'INVALID_SUBJECT', evidence: { reference: `invalid:${command.operationKey}` } }
    }
    try {
      const res = await callMediaCore<CoreFulfillmentResponse>('/internal/fulfillment/execute', {
        operationKey: command.operationKey,
        orderId: command.orderId,
        subject: {
          issuer: String(command.input.serviceNamespace ?? config.mediaPass.namespace),
          userId: monexusUserId,
        },
        sku: command.sku,
        policyVersion: 1,
      })
      return mapCoreResponse(command.sku, res)
    } catch (err) {
      return mapTransportError(err)
    }
  },

  async query(command: FulfillmentCommand): Promise<RemoteObservation> {
    try {
      const res = await callMediaCore<CoreFulfillmentResponse>('/internal/fulfillment/query', {
        operationKey: command.operationKey,
      })
      return mapCoreResponse(command.sku, res)
    } catch (err) {
      return mapTransportError(err)
    }
  },

  async cancel(command: FulfillmentCommand): Promise<RemoteObservation> {
    try {
      const res = await callMediaCore<CoreFulfillmentResponse>('/internal/fulfillment/cancel', {
        operationKey: command.operationKey,
      })
      return mapCoreResponse(command.sku, res)
    } catch (err) {
      return mapTransportError(err)
    }
  },
}
