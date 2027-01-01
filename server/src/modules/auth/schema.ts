import { z } from 'zod'
import { urlSchema } from '../../lib/schemaFormats.js'
import { isPresetAvatarUrl } from './avatarPresets.js'
import { HUMAN_VERIFICATION_PAYLOAD_MAX_BYTES } from './humanVerification/types.js'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordPolicyIssue } from '../../lib/passwordPolicy.js'

const normalizedEmailSchema = z.string()
  .trim()
  .toLowerCase()
  .email('请输入有效的邮箱地址')
  .max(320, '邮箱地址过长')

const humanVerificationSchema = z.object({
  provider: z.enum(['altcha', 'turnstile']),
  payload: z.string().min(1, '安全验证证明不能为空').max(
    HUMAN_VERIFICATION_PAYLOAD_MAX_BYTES,
    '安全验证证明过长',
  ),
}).strict()

export const humanChallengeQuerySchema = z.object({
  action: z.enum(['register', 'forgot_password', 'login']),
}).strict()

// Only new passwords are checked; login keeps accepting existing credentials.
// Reset/change only bound the length here because the account context needed
// for the full policy is checked in passwordService.
const newPasswordLengthSchema = z.string()
  .min(PASSWORD_MIN_LENGTH, `密码至少 ${PASSWORD_MIN_LENGTH} 位`)
  .max(PASSWORD_MAX_LENGTH, `密码不能超过 ${PASSWORD_MAX_LENGTH} 位`)

const optionalInviteCodeSchema = z.preprocess(
  value => {
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed.toUpperCase()
  },
  z.string().regex(/^[A-Z0-9]{8}$/, '邀请码格式不正确').optional(),
)

const nullableInviteCodeSchema = z.preprocess(
  value => {
    if (value === null || value === undefined) return value
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed.toUpperCase()
  },
  z.union([
    z.null(),
    z.string().regex(/^[A-Z0-9]{8}$/, '邀请码格式不正确'),
  ]).optional(),
)

const registrationTokenSchema = z.string()
  .trim()
  .min(1, '注册确认令牌不能为空')
  .max(4_096, '注册确认令牌无效')

export const registerStartSchema = z.object({
  email: normalizedEmailSchema,
  inviteCode: optionalInviteCodeSchema,
  humanVerification: humanVerificationSchema.optional(),
  turnstileToken: z.string().trim().max(4_096, '安全验证令牌过长').optional(),
}).strict()

export const registerInspectSchema = z.object({
  token: registrationTokenSchema,
}).strict()

export const registerCompleteSchema = z.object({
  token: registrationTokenSchema,
  // Full password policy (including email/nickname context) runs in registrationService.
  password: z.string(),
  inviteCode: nullableInviteCodeSchema,
  // SPEC-LEGAL-001：协议确认 { document: version }。缺失/版本过期的判定
  // 在 service 层按 enforcement 分级（REQUIRED/STALE）；这里只约束形状。
  agreements: z.record(
    z.string().trim().min(1).max(64),
    z.string().trim().min(1).max(32),
  ).refine(value => Object.keys(value).length <= 8, '协议确认条目过多').optional(),
  nickname: z.string().trim().min(1).max(20, '昵称最多 20 字').optional(),
}).strict()

export const registerSchema = z.object({
  email: normalizedEmailSchema,
  // Length is part of passwordPolicyIssue below; repeating it here would
  // report the same issue twice.
  password: z.string(),
  inviteCode: optionalInviteCodeSchema,
  humanVerification: humanVerificationSchema.optional(),
  turnstileToken: z.string().trim().max(4_096, '安全验证令牌过长').optional(),
  agreements: z.record(
    z.string().trim().min(1).max(64),
    z.string().trim().min(1).max(32),
  ).refine(value => Object.keys(value).length <= 8, '协议确认条目过多').optional(),
  nickname: z.string().trim().min(1).max(20, '昵称最多 20 字').optional(),
}).strict().superRefine((body, ctx) => {
  const issue = passwordPolicyIssue(body.password, body)
  if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: issue })
})
export const loginSchema = z.object({
  email: normalizedEmailSchema,
  password: z.string().min(1, '请输入密码'),
  // Required by the service only after repeated failures for this email.
  humanVerification: humanVerificationSchema.optional(),
})

export const expectedSessionBodySchema = z.object({
  expectedSessionId: z.guid('登录会话标识无效').optional(),
}).strict().optional().default({})

const mfaChallengeIdSchema = z.guid('MFA 验证请求无效')

// Keep the factor payload broadly shaped enough for a wrong TOTP/recovery
// code to receive the deliberately generic MFA verification error rather
// than turning format differences into an oracle.
export const mfaEnrollmentStartSchema = z.object({
  challengeId: mfaChallengeIdSchema,
}).strict()

export const mfaEnrollmentConfirmSchema = z.object({
  challengeId: mfaChallengeIdSchema,
  code: z.string().min(1).max(128),
}).strict()

export const mfaVerifySchema = z.object({
  challengeId: mfaChallengeIdSchema,
  method: z.enum(['totp', 'recovery']),
  code: z.string().min(1).max(128),
}).strict()

export const forgotPasswordSchema = z.object({
  email: normalizedEmailSchema,
  // Optional at the schema boundary so ABUSE_PROTECTION_MODE=off retains the
  // legacy request shape. Enforce mode maps omission to a named security error
  // in the service layer.
  humanVerification: humanVerificationSchema.optional(),
  turnstileToken: z.string().trim().max(4_096, '安全验证令牌过长').optional(),
}).strict()

export const resetPasswordSchema = z.object({
  token: z.string().min(1, '令牌不能为空'),
  password: newPasswordLengthSchema,
})

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码'),
  newPassword: newPasswordLengthSchema,
  expectedSessionId: z.guid('登录会话标识无效').optional(),
  clearCookie: z.boolean().optional(),
})

export const updateMeSchema = z.object({
  nickname: z.string().trim().min(1, '昵称不能为空').max(20, '昵称最多 20 字').optional(),
  avatarUrl: z.string().max(2048, '头像 URL 过长')
    .refine((value) => isPresetAvatarUrl(value) || urlSchema.safeParse(value).success, '头像 URL 无效')
    .nullable().optional(),
}).strict()

export const sessionIdParamSchema = z.object({
  sessionId: z.guid('会话标识无效'),
})

export const verifyEmailSchema = z.object({
  token: z.string().min(1, '令牌不能为空'),
}).strict()
