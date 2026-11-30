import { HttpError } from '../httpError.js'

export const replyStatuses = ['unreplied', 'replied', 'removed'] as const
export const sentiments = ['positive', 'neutral', 'negative'] as const

export function normalizeReviewText(value: string) {
  return value.replace(/\r\n?/g, '\n')
}

export function hasReviewControlCharacters(value: string) {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)
}

const sensitivePatterns = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/i,
  /[a-z][a-z\d+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s/@]+/i,
  /https?:\/\/[^\s<>"']+[?&](?:token|access_token|auth_token|subscription_token|subscribe_token)=[^\s<>"'&#]+/i,
  /https?:\/\/[^\s<>"']+\/(?:subscribe|subscription|sub)\/[^\s<>"'/?#]{16,}/i,
  /(?:\b(?:username|user|login|account|email)\b|账号|账户|用户名|邮箱)\s*[:：=]\s*[^\s,，;；]+[\s,，;；]+(?:\b(?:password|passwd|pwd)\b|密码)\s*[:：=]\s*\S+/i,
  /(?:\b(?:password|passwd|pwd)\b|密码)\s*[:：=]\s*[^\s,，;；]+[\s,，;；]+(?:\b(?:username|user|login|account|email)\b|账号|账户|用户名|邮箱)\s*[:：=]\s*\S+/i,
]

export function rejectSensitiveReviewText(field: 'comment' | 'text' | 'note', value?: string) {
  if (value === undefined || !sensitivePatterns.some(pattern => pattern.test(value))) return
  const message = '请移除可能包含的账号、凭据或私密链接'
  throw new HttpError(400, 'REVIEW_SENSITIVE_CONTENT', message, [{ field, message }])
}
