import type { AiModelProbeErrorCategory } from '../../api/adminAi'

export const PROBE_ERROR_CATEGORY_LABELS: Record<AiModelProbeErrorCategory, string> = {
  auth: '鉴权问题',
  balance: '余额/额度问题',
  parameters: '参数/协议问题',
  model: '模型不可用',
  rate_limit: '上游限流',
  output: '输出格式异常',
  network: '网络/服务异常',
  policy: '硬熔断阻断',
}

export function inferProbeErrorCategoryFromCode(
  code: string | null | undefined,
): AiModelProbeErrorCategory | null {
  switch (code) {
    case 'unauthorized':
      return 'auth'
    case 'insufficient_balance':
      return 'balance'
    case 'invalid_parameters':
    case 'bad_request':
      return 'parameters'
    case 'model_unavailable':
      return 'model'
    case 'rate_limited':
      return 'rate_limit'
    case 'refused':
    case 'output_unparseable':
      return 'output'
    case 'hard_disabled':
      return 'policy'
    case 'timeout':
    case 'unavailable':
      return 'network'
    default:
      return null
  }
}
