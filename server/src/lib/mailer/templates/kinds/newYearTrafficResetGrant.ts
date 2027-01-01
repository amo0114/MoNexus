import type { MailMessage } from '../../types.js'
import { htmlEscape } from '../escape.js'
import {
  ctaButtonHtml,
  headingHtml,
  joinText,
  kvTableHtml,
  linkFallbackHtml,
  mutedParagraphHtml,
  paragraphHtml,
  wrapHtml,
} from '../layout.js'
import { MAIL_COLORS, resolveMailBrand, type MailBrandContext } from '../tokens.js'

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif"

export interface NewYearTrafficResetGrantVars {
  to: string
  productLabel: string
  portalUrl: string
  expiresAtLabel: string
  brand?: Partial<MailBrandContext>
}

function festiveHeaderBadgeHtml(): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;border-collapse:separate;border-spacing:0;background-color:#FAF6F0;border:1px solid #E8D9C5;border-radius:10px;">
  <tr>
    <td align="center" style="padding:16px 20px;font-family:${FONT};">
      <span style="display:inline-block;padding:3px 10px;border-radius:4px;background-color:#A9262E;color:#FDF6EC;font-size:11px;font-weight:700;letter-spacing:0.14em;line-height:1.4;">岁启新元 · 2027</span>
      <div style="margin-top:8px;font-size:13px;font-weight:600;letter-spacing:0.12em;color:#7C3A2D;line-height:1.5;">律回春渐 · 丁未新岁安康</div>
    </td>
  </tr>
</table>`
}

function warmCareBoxHtml(title: string, body: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px 0;border-collapse:separate;border-spacing:0;background-color:#FAF8F3;border:1px solid #E5DEC9;border-left:4px solid #A9262E;border-radius:8px;">
  <tr>
    <td style="padding:14px 16px;font-family:${FONT};text-align:left;">
      <div style="font-size:13px;font-weight:700;color:#7C2D2D;margin:0 0 6px 0;letter-spacing:0.03em;">${htmlEscape(title)}</div>
      <div style="font-size:14px;line-height:1.65;color:${MAIL_COLORS.text};margin:0;">${htmlEscape(body)}</div>
    </td>
  </tr>
</table>`
}

function closingSignatureHtml(wish: string, signoff: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 18px 0;border-collapse:collapse;">
  <tr>
    <td style="padding-top:16px;border-top:1px dashed ${MAIL_COLORS.border};font-family:${FONT};text-align:left;">
      <p style="margin:0 0 8px 0;font-size:14px;line-height:1.7;color:${MAIL_COLORS.text};">${htmlEscape(wish)}</p>
      <p style="margin:0;font-size:13px;font-weight:600;color:${MAIL_COLORS.primary};letter-spacing:0.04em;">${htmlEscape(signoff)}</p>
    </td>
  </tr>
</table>`
}

export function renderNewYearTrafficResetGrant(vars: NewYearTrafficResetGrantVars): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const subject = `2027 新年快乐｜送你一份「${vars.productLabel}」免费流量重置礼遇`
  const title = '新年快乐，愿新岁一路畅行'
  const greeting = '亲爱的朋友，2027 年元旦快乐：'
  const warmStory = `新年的第一缕晨光已经落下，非常感谢你在过去一年里一直陪伴和支持 ${brand.siteName}。每一段平稳顺畅的连接背后，都离不开你的信任——这份情谊，我们一直放在心里。`
  const giftIntro = `值此岁首迎新之际，我们特意为仍在有效期内的「${vars.productLabel}」老朋友准备了一份开年心意：已为你的账号自动入账 1 次免费流量重置机会，无需手动领取，也不消耗积分。使用时当期已用流量将立即清零，套餐总流量与到期时间保持不变。`
  const careNote = `今天正逢月初，系统刚为你完成自动重置；如果当前已用流量还是 0 GB，完全不必着急——这次免费重置机会会一直为你稳妥留着，等之后工作赶进度、刷剧或春节假期流量快见底时，随时回来一键清零就好。即使中途套餐短暂过期，只要在 ${vars.expiresAtLabel} 前续费回原套餐，这份未使用的次数依然为你保留。`
  const webOnlyNote = `温馨说明：本次新年礼遇仅限登录 ${brand.siteName} 网站（Web 端）查看并使用，不支持 QQ 机器人兑换。`
  const wish = '愿新的一年，山河锦绣、喜乐常伴；也愿你在每一个奔赴热爱的日子里，网络常通、心安自在。'
  const signoff = `—— ${brand.siteName} 团队敬上 · 2027 年元旦`

  const text = joinText(
    '【岁启新元 · 2027｜丁未新岁安康】',
    greeting,
    warmStory,
    giftIntro,
    [
      `适用套餐：${vars.productLabel}`,
      '新年礼遇：1 次免费流量重置（已自动入账）',
      `使用有效期：${vars.expiresAtLabel}（持续至元宵节）`,
      '使用渠道：仅限 MoNexus 网站（不支持 QQ 机器人兑换）',
    ].join('\n'),
    `贴心提示：${careNote}`,
    webOnlyNote,
    `查看我的新年礼遇：${vars.portalUrl}`,
    `${wish}\n${signoff}`,
  )

  const bodyHtml = [
    festiveHeaderBadgeHtml(),
    headingHtml(title, 'center'),
    paragraphHtml(greeting, 'left'),
    paragraphHtml(warmStory, 'left'),
    paragraphHtml(giftIntro, 'left'),
    kvTableHtml([
      { label: '适用套餐', value: vars.productLabel },
      { label: '新年礼遇', value: '1 次免费流量重置（已自动入账）' },
      { label: '使用有效期', value: `${vars.expiresAtLabel}（持续至元宵节）` },
      { label: '使用渠道', value: '仅限 MoNexus 网站使用（不支持 QQ 机器人兑换）' },
    ]),
    warmCareBoxHtml('贴心提示 · 留到真正需要时再用', careNote),
    ctaButtonHtml('查看我的新年礼遇', vars.portalUrl),
    mutedParagraphHtml(webOnlyNote, 'left'),
    closingSignatureHtml(wish, signoff),
    linkFallbackHtml(vars.portalUrl),
  ].join('\n')

  return {
    to: vars.to,
    subject,
    text,
    html: wrapHtml({ brand, bodyHtml, preheader: '感谢一路相伴！你的「战斗老母鸡套餐」1 次免费流量重置已自动到账，有效期至元宵节。' }),
  }
}
