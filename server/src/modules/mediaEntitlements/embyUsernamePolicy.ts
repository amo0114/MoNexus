import { randomBytes } from 'node:crypto'

export const EMBY_USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/
const HAS_ASCII_LETTER_RE = /[a-zA-Z]/

const RESERVED_EMBY_USERNAMES = new Set([
  'moyuan',
  'u_moyuan',
  'family',
  'admin',
  'administrator',
  'root',
  'system',
  'emby',
  'jellyfin',
  'monexus',
  'support',
  'staff',
  'moderator',
  'guest',
  'test',
  'null',
  'undefined',
  'default',
  'public',
  'media',
  'movies',
  'tv',
  'av',
])

// 31 unambiguous lowercase alphanumeric characters (excludes 0, o, 1, l, i).
// 31^6 = 887,503,681 combinations for collision-resistant `mv_xxxxxx` auto-generation.
const AUTO_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

export type UsernameValidationResult =
  | { ok: true; username: string }
  | { ok: false; message: string }

export function validateCustomEmbyUsername(raw: unknown): UsernameValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, message: '请输入有效的 Emby 用户名' }
  }
  const username = raw.trim()
  if (!EMBY_USERNAME_RE.test(username) || !HAS_ASCII_LETTER_RE.test(username)) {
    return {
      ok: false,
      message: '用户名须为 3–24 位字母、数字、下划线或短横线，且至少包含 1 个字母（例如 moyuan0115）',
    }
  }
  const lower = username.toLowerCase()
  if (RESERVED_EMBY_USERNAMES.has(lower) || lower.startsWith('mn_')) {
    return { ok: false, message: '该用户名为系统保留名称，请换一个自定义用户名' }
  }
  return { ok: true, username }
}

export function generateAutoEmbyUsername(): string {
  const bytes = randomBytes(6)
  let suffix = ''
  for (let i = 0; i < 6; i += 1) {
    suffix += AUTO_ALPHABET[bytes[i] % AUTO_ALPHABET.length]
  }
  return `mv_${suffix}`
}
