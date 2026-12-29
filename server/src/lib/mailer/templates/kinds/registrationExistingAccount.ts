import type { MailMessage } from '../../types.js'
import {
  ctaButtonHtml,
  headingHtml,
  joinText,
  linkFallbackHtml,
  mutedParagraphHtml,
  paragraphHtml,
  wrapHtml,
} from '../layout.js'
import { resolveMailBrand, type MailBrandContext } from '../tokens.js'

export interface RegistrationExistingAccountVars {
  to: string
  loginUrl: string
  forgotPasswordUrl: string
  brand?: Partial<MailBrandContext>
}

export function renderRegistrationExistingAccount(
  vars: RegistrationExistingAccountVars,
): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const title = '该邮箱已注册账号'
  const lead = `有人刚刚尝试使用此邮箱在 ${brand.siteName} 注册新账号。该邮箱已有对应账号，无需重新注册。`
  const subject = `${brand.siteName} 账号安全提醒`

  const text = joinText(
    lead,
    `如为本人操作，请直接登录：\n${vars.loginUrl}`,
    `如忘记密码，可通过以下链接找回：\n${vars.forgotPasswordUrl}`,
    '如非本人操作，请忽略本邮件，您的账号安全未受影响。',
  )

  const bodyHtml = [
    headingHtml(title, 'center'),
    paragraphHtml(lead, 'center'),
    ctaButtonHtml('前往登录', vars.loginUrl),
    paragraphHtml('如忘记密码，您也可以前往找回密码页面重设密码。', 'center'),
    linkFallbackHtml(vars.forgotPasswordUrl),
    mutedParagraphHtml('如非本人操作，请忽略本邮件，您的账号安全未受影响。', 'left'),
  ].join('\n')

  return {
    to: vars.to,
    subject,
    text,
    html: wrapHtml({ brand, bodyHtml, preheader: lead }),
  }
}
