// Shared by the admin ban dialogs and the banned user's appeal page, so both
// sides name a ban reason the same way.
export const BAN_REASONS = [
  { value: 'abuse', label: '滥用或骚扰' },
  { value: 'fraud', label: '欺诈或盗刷' },
  { value: 'incentive_abuse', label: '刷取激励' },
  { value: 'security', label: '账号安全风险' },
  { value: 'policy_violation', label: '违反平台规则' },
  { value: 'other', label: '其他' },
]

export function banReasonLabel(code: string): string {
  if (code === 'legacy_unknown') return '历史封禁'
  return BAN_REASONS.find((r) => r.value === code)?.label ?? '其他'
}
