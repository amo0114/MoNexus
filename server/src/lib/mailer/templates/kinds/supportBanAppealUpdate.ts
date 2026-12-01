import type { MailMessage } from '../../types.js'
import { ctaButtonHtml, headingHtml, joinText, linkFallbackHtml, mutedParagraphHtml, paragraphHtml, wrapHtml } from '../layout.js'
import { resolveMailBrand, type MailBrandContext } from '../tokens.js'

export interface SupportBanAppealUpdateVars {
  to: string
  ticketNo: string
  loginUrl: string
  brand?: Partial<MailBrandContext>
}

/** Deliberately carries no reply text, ban reason or outcome: those stay behind login. */
export function renderSupportBanAppealUpdate(vars: SupportBanAppealUpdateVars): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const subject = `${brand.siteName} 封禁申诉有新进展`
  const lead = `您的封禁申诉（${vars.ticketNo}）有新进展，请登录查看。`
  const text = joinText(lead, `登录链接：\n${vars.loginUrl}`, '如非本人操作，请忽略本邮件。')
  const bodyHtml = [
    headingHtml('封禁申诉有新进展', 'center'),
    paragraphHtml(lead, 'center'),
    ctaButtonHtml('登录查看', vars.loginUrl),
    linkFallbackHtml(vars.loginUrl),
    mutedParagraphHtml('如非本人操作，请忽略本邮件。', 'left'),
  ].join('\n')
  return { to: vars.to, subject, text, html: wrapHtml({ brand, bodyHtml, preheader: lead }) }
}
