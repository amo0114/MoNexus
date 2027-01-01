import type { MailMessage } from '../../types.js'
import {
  headingHtml,
  joinText,
  mutedParagraphHtml,
  otpCodeHtml,
  paragraphHtml,
  wrapHtml,
} from '../layout.js'
import { resolveMailBrand, type MailBrandContext } from '../tokens.js'

export interface ChatBindOtpVars {
  to: string
  code: string
  expiresMinutes?: number
  platform?: string
  botUsername?: string
  brand?: Partial<MailBrandContext>
}

/**
 * SPEC-CHAT-BOT-001：把聊天机器人账号（QQ / Telegram）绑定到站内账号的验证码邮件。
 *
 * 按 platform 区分平台文案：QQ 保持原有群内 `/确认 <码>` 引导；Telegram 明确提示
 * 在官方机器人私聊中输入 6 位验证码，避免误导用户去 QQ 群或网页找输入框。
 */
export function renderChatBindOtp(vars: ChatBindOtpVars): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const minutes = vars.expiresMinutes ?? 10
  const isTelegram = String(vars.platform ?? 'qq').toLowerCase() === 'telegram'

  if (isTelegram) {
    const botLabel = vars.botUsername ? `@${vars.botUsername.replace(/^@/, '')}` : '官方 Telegram 机器人'
    const title = '绑定 Telegram 机器人'
    const lead = `您正在将 Telegram 账号绑定到 ${brand.siteName} 站内账号，请仅在与 ${botLabel} 的私聊中输入下方 6 位验证码完成绑定。`
    const subject = `${brand.siteName} Telegram 绑定验证码`

    const text = joinText(
      lead,
      `验证码：${vars.code}`,
      `有效期 ${minutes} 分钟。请勿在群聊或向他人转发此验证码。`,
      '如非本人操作，请忽略本邮件。未持有验证码时，他人无法将 Telegram 绑定到您的账号。',
    )

    const bodyHtml = [
      headingHtml(title, 'center'),
      paragraphHtml(lead, 'center'),
      otpCodeHtml(vars.code),
      paragraphHtml(`有效期 ${minutes} 分钟，请仅在 ${botLabel} 私聊中输入上方 6 位验证码。`, 'center'),
      mutedParagraphHtml(
        '如非本人操作，请忽略本邮件。未持有验证码时，他人无法将 Telegram 绑定到您的账号。',
        'left',
      ),
    ].join('\n')

    return {
      to: vars.to,
      subject,
      text,
      html: wrapHtml({ brand, bodyHtml, preheader: `Telegram 绑定验证码有效期 ${minutes} 分钟` }),
    }
  }

  const title = '绑定 QQ 机器人'
  const lead = '您正在将 QQ 账号绑定到站内账号，请在群聊或私聊中发送下方验证码完成绑定。'
  const subject = `${brand.siteName} 绑定验证码`

  const text = joinText(
    lead,
    `验证码：/确认 ${vars.code}`,
    `有效期 ${minutes} 分钟。`,
    '如非本人操作，请忽略本邮件。未持有验证码时，他人无法将 QQ 绑定到您的账号。',
  )

  const bodyHtml = [
    headingHtml(title, 'center'),
    paragraphHtml(lead, 'center'),
    // 与群聊里的实际命令保持一致，用户直接照抄即可。
    otpCodeHtml(`/确认 ${vars.code}`),
    paragraphHtml(`有效期 ${minutes} 分钟，请在 QQ 群中发送上述命令。`, 'center'),
    mutedParagraphHtml(
      '如非本人操作，请忽略本邮件。未持有验证码时，他人无法将 QQ 绑定到您的账号。',
      'left',
    ),
  ].join('\n')

  return {
    to: vars.to,
    subject,
    text,
    html: wrapHtml({ brand, bodyHtml, preheader: `绑定验证码有效期 ${minutes} 分钟` }),
  }
}
