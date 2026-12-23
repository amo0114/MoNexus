import { Prisma } from '@prisma/client'
import { config } from '../config/index.js'
import { businessRegistry } from './businessRegistry.js'
import { lockCsReadReceiptsConfigExclusive } from './csLocks.js'
import { badRequest } from './httpError.js'
import { prisma } from './prisma.js'
import { MAX_CONFIGURABLE_PAGE_SIZE } from './paginationPolicy.js'

export const systemConfigKeys = [
  'notificationEnabled',
  'notificationExpiryDays',
  'registerReward',
  'checkinReward',
  'inviteReward',
  // SPEC-ENGAGE-001：连签阶梯、月度全勤、补签与待领取有效期。
  'checkinStreakReward3',
  'checkinStreakReward7',
  'checkinStreakReward14',
  'checkinStreakReward30',
  'checkinMonthlyReward',
  'checkinMakeupPrice',
  'checkinMakeupMonthlyLimit',
  'checkinRewardClaimDays',
  'checkinDeductMaxBps',
  'checkinPointsTtlDays',
  'refreshTokenMaxAgeDays',
  'defaultPageSize',
  'maxPageSize',
  'lowStockThreshold',
  'memberTierSilverThreshold',
  'memberTierGoldThreshold',
  'memberTierPlatinumThreshold',
  'memberTierSilverBonusBps',
  'memberTierGoldBonusBps',
  'memberTierPlatinumBonusBps',
  // 结算高风险二次验证阈值（0 = 关闭该维度）
  'checkoutVerifyAmountThreshold',
  'checkoutVerifyDailyThreshold',
  // P5 受控文件交付
  'fileUrlTtlSeconds',
  'fileAccessWindowDays',
  'deliveryFileMaxMb',
  // P5.5 低库存邮件告警重发冷却（0 = 进入低位只发一次，不重发）
  'lowStockNotifyCooldownHours',
  // P6a 订单计时配置化（原硬编码 7 天）
  'autoCloseDays',
  'fulfillmentSlaDays',
  'acceptTimeoutHours',
  // P6a 订阅到期前提醒提前天数（0 = 关闭到期前提醒，仅到期时提醒）
  'subscriptionRemindDays',
  // P7b 自动开通外呼最大尝试次数（0 = 运维刹车：只建任务不外呼不转状态）
  'autoProvisionMaxAttempts',
  // SPEC-OPS-REGMAIL-001 公开注册总开关（1 = 开启，0 = 关闭）
  'registrationEnabled',
  // SPEC-RAP-001：邮箱资格、奖励冷静期与邀请码额度。
  'emailVerificationRequiredForValue',
  'growthRewardHoldDays',
  'referralInviterMinAgeDays',
  'referralDailyQualifiedLimit',
  'referralLifetimeQualifiedLimit',
  // SPEC-INVITE-001：invite-only 开关、发码资格门槛、周期名额与码有效期。
  'registrationInviteOnly',
  'inviteMinTierRank',
  'inviteQuotaUserMonthly',
  'inviteQuotaMerchantMonthly',
  'inviteCodeTtlDays',
  // SPEC-MERCH-001 §12：自然热卖与合作伙伴权益（F0 shared constants）。
  'hotWindowDays',
  'hotMinSales',
  'hotTopPercent',
  'hotRecomputeMinutes',
  'hotRunTimeoutMinutes',
  'partnerSpendWindowDays',
  'partnerMinPromotionPoints',
  'partnerEntitlementDays',
  // SPEC-AI-001 §11.2：AI 商品说明整理每角色每日次数（0 = 该角色不可调用）。
  'aiProductCopilotDailyQuotaAdmin',
  'aiProductCopilotDailyQuotaMerchant',
  // SPEC-MERCHANT-AGENT-001：商家经营助手每日任务次数（只支持商家角色）。
  'aiMerchantAgentDailyQuotaMerchant',
  // add-paid-customer-service-v1：三态生产开放开关（0=off, 1=pilot, 2=all；受保护键，禁走通用 PUT /api/admin/config/:key）
  'csPreSalesMode',
  'csTrialMode',
  'csPaidPurchaseMode',
  // add-paid-customer-service-v1：免费起草/预览配额、上游预算与可配置运行参数
  'csAiDraftDailyQuotaMerchant',
  'csAiDraftDailyQuotaPlatform',
  'csAiPreviewDailyQuotaMerchant',
  'csAiPreviewDailyQuotaPlatform',
  'csAiUpstreamDailyBudgetMerchant',
  'csAiUpstreamDailyBudgetPlatform',
  'csAiDebounceSec',
  'csAiMaxDebounceWaitSec',
  'csReceptionIdleTimeoutMin',
  'csPreSalesMaxOpenPerBuyer',
  'csPreSalesBuyerRateLimitPerMin',
  // add-paid-customer-service-v1 (M3a): 防饥饿与修正版防滥用参数（零新迁移）
  'csAiBuyerDailyLimitPreSales',
  'csAiBuyerDailyLimitAfterSales',
  'csAfterSalesBuyerRateLimitPerMin',
  'csAiSuppressionConsecutiveLimit',
  'csAiSuppressionNoticeCooldownSec',
  'csAiQuotaLowWatermarkPercent',
  'csAiMerchantBurnWindowMin',
  'csAiMerchantBurnMinCount',
  'csAiMerchantBurnPercentOfEntitlement',
  'csAiMerchantBurnCooldownMin',
  'aiChatSendStoreFalse',
  // add-cs-read-receipts-and-im-inbox：店铺级已读回执应急开关（1=启用，0=停用）
  'csReadReceiptsEnabled',
] as const

export type SystemConfigKey = typeof systemConfigKeys[number]

const oneDayMs = 24 * 60 * 60 * 1000

const TIER_THRESHOLD_KEYS = [
  'memberTierSilverThreshold',
  'memberTierGoldThreshold',
  'memberTierPlatinumThreshold',
] as const

const TIER_BONUS_KEYS = [
  'memberTierSilverBonusBps',
  'memberTierGoldBonusBps',
  'memberTierPlatinumBonusBps',
] as const

const TIER_KEYS = [...TIER_THRESHOLD_KEYS, ...TIER_BONUS_KEYS] as const

type TierKey = typeof TIER_KEYS[number]

export const systemConfigDefaults: Record<SystemConfigKey, number> = {
  // Env bootstraps missing rows; saving in the admin panel makes DB authoritative.
  get notificationEnabled() { return config.notification.enabled ? 1 : 0 },
  get notificationExpiryDays() { return config.notification.expiryDays },
  registerReward: config.registerReward,
  checkinReward: config.checkinReward,
  // SPEC-ENGAGE-001 §3.6：按签到 5/天测算，满勤月 = 150 + 75 = 225（用户确认 200–250）。
  checkinStreakReward3: 5,
  checkinStreakReward7: 10,
  checkinStreakReward14: 15,
  checkinStreakReward30: 25,
  checkinMonthlyReward: 20,
  checkinMakeupPrice: 20,
  checkinMakeupMonthlyLimit: 2,
  checkinRewardClaimDays: 30,
  checkinDeductMaxBps: 2000,
  checkinPointsTtlDays: 180,
  inviteReward: config.inviteReward,
  refreshTokenMaxAgeDays: Math.floor(config.refreshTokenMaxAgeMs / oneDayMs),
  defaultPageSize: businessRegistry.pagination.defaultPageSize,
  maxPageSize: businessRegistry.pagination.maxPageSize,
  lowStockThreshold: businessRegistry.inventory.lowStockThreshold,
  memberTierSilverThreshold: 1000,
  memberTierGoldThreshold: 5000,
  memberTierPlatinumThreshold: 20000,
  memberTierSilverBonusBps: 500,
  memberTierGoldBonusBps: 1000,
  memberTierPlatinumBonusBps: 2000,
  checkoutVerifyAmountThreshold: 0,
  checkoutVerifyDailyThreshold: 0,
  fileUrlTtlSeconds: 300,
  fileAccessWindowDays: 30,
  deliveryFileMaxMb: 100,
  lowStockNotifyCooldownHours: 24,
  autoCloseDays: 7,
  fulfillmentSlaDays: 7,
  acceptTimeoutHours: 24,
  subscriptionRemindDays: 3,
  autoProvisionMaxAttempts: 5,
  // REG-01：缺记录默认开启，保证升级到本版本的站点行为不变。
  registrationEnabled: 1,
  // RAP-01：默认先保持未验证账户的既有交易兼容性，运营按发布流程再开启。
  emailVerificationRequiredForValue: 0,
  growthRewardHoldDays: 7,
  referralInviterMinAgeDays: 30,
  referralDailyQualifiedLimit: 3,
  referralLifetimeQualifiedLimit: 20,
  // SPEC-INVITE-001 IV-08/IV-12：默认关闭 invite-only、金卡门槛、3/10 枚月名额、14 天有效期。
  registrationInviteOnly: 0,
  inviteMinTierRank: 2,
  inviteQuotaUserMonthly: 3,
  inviteQuotaMerchantMonthly: 10,
  inviteCodeTtlDays: 14,
  // SPEC-MERCH-001 §12（F0）
  hotWindowDays: 30,
  hotMinSales: 5,
  hotTopPercent: 20,
  hotRecomputeMinutes: 60,
  hotRunTimeoutMinutes: 30,
  partnerSpendWindowDays: 90,
  partnerMinPromotionPoints: 1000,
  partnerEntitlementDays: 30,
  // 保守默认：试点数值按模型单价与调用频率测算后由运营配置。
  aiProductCopilotDailyQuotaAdmin: 0,
  aiProductCopilotDailyQuotaMerchant: 0,
  aiMerchantAgentDailyQuotaMerchant: 0,
  // add-paid-customer-service-v1：生产默认全部关闭（0=off），试点与正式开放走专用锁控接口。
  csPreSalesMode: 0,
  csTrialMode: 0,
  csPaidPurchaseMode: 0,
  csAiDraftDailyQuotaMerchant: 0,
  csAiDraftDailyQuotaPlatform: 0,
  csAiPreviewDailyQuotaMerchant: 0,
  csAiPreviewDailyQuotaPlatform: 0,
  csAiUpstreamDailyBudgetMerchant: 0,
  csAiUpstreamDailyBudgetPlatform: 0,
  csAiDebounceSec: 5,
  csAiMaxDebounceWaitSec: 20,
  csReceptionIdleTimeoutMin: 15,
  csPreSalesMaxOpenPerBuyer: 10,
  csPreSalesBuyerRateLimitPerMin: 12,
  csAiBuyerDailyLimitPreSales: 20,
  csAiBuyerDailyLimitAfterSales: 50,
  csAfterSalesBuyerRateLimitPerMin: 30,
  csAiSuppressionConsecutiveLimit: 3,
  csAiSuppressionNoticeCooldownSec: 60,
  csAiQuotaLowWatermarkPercent: 20,
  csAiMerchantBurnWindowMin: 10,
  csAiMerchantBurnMinCount: 15,
  csAiMerchantBurnPercentOfEntitlement: 30,
  csAiMerchantBurnCooldownMin: 30,
  aiChatSendStoreFalse: 0,
  csReadReceiptsEnabled: 1,
}


export const systemConfigDescriptions: Record<SystemConfigKey, string> = {
  notificationEnabled: '启用站内通知',
  notificationExpiryDays: '新通知保留天数',
  registerReward: '新用户注册奖励积分',
  checkinReward: '每日签到奖励积分',
  checkinStreakReward3: '连签 3 天奖励积分',
  checkinStreakReward7: '连签 7 天奖励积分',
  checkinStreakReward14: '连签 14 天奖励积分',
  checkinStreakReward30: '连签 30 天奖励积分（之后每满 30 天再发一次）',
  checkinMonthlyReward: '月度全勤奖励积分',
  checkinMakeupPrice: '单次补签消耗积分',
  checkinMakeupMonthlyLimit: '每月补签次数上限（0 = 关闭补签）',
  checkinRewardClaimDays: '连签/全勤奖励待领取有效天数',
  checkinDeductMaxBps: '纽粒（NexuDot）单笔订单最高抵扣比例（万分比）',
  checkinPointsTtlDays: '纽粒（NexuDot）滚动有效期天数',
  inviteReward: '邀请新用户奖励积分',
  refreshTokenMaxAgeDays: 'Refresh Token 滑动续期天数',
  defaultPageSize: '列表默认分页大小',
  maxPageSize: '列表最大分页大小',
  lowStockThreshold: '低库存提醒阈值',
  memberTierSilverThreshold: '银卡会员累计积分门槛',
  memberTierGoldThreshold: '金卡会员累计积分门槛',
  memberTierPlatinumThreshold: '铂金会员累计积分门槛',
  memberTierSilverBonusBps: '银卡签到/邀请奖励加成基点（万分之）',
  memberTierGoldBonusBps: '金卡签到/邀请奖励加成基点（万分之）',
  memberTierPlatinumBonusBps: '铂金签到/邀请奖励加成基点（万分之）',
  checkoutVerifyAmountThreshold: '单笔兑换需密码确认的金额阈值',
  checkoutVerifyDailyThreshold: '当日累计兑换需密码确认的金额阈值',
  fileUrlTtlSeconds: '文件下载签名链接有效期',
  fileAccessWindowDays: '买家交付后下载窗口天数',
  deliveryFileMaxMb: '交付文件大小上限',
  lowStockNotifyCooldownHours: '低库存邮件重发冷却时长',
  autoCloseDays: '已交付订单自动确认关闭天数',
  fulfillmentSlaDays: '人工服务履约时限天数',
  acceptTimeoutHours: '人工服务接单期限小时数',
  subscriptionRemindDays: '订阅到期前提醒提前天数',
  autoProvisionMaxAttempts: '自动开通外呼最大尝试次数',
  registrationEnabled: '允许新用户注册',
  emailVerificationRequiredForValue: '未验证邮箱的价值操作门槛',
  growthRewardHoldDays: '注册与邀请奖励冷静期',
  referralInviterMinAgeDays: '邀请码邀请人最小账户年龄',
  referralDailyQualifiedLimit: '邀请码每日合格人数上限',
  referralLifetimeQualifiedLimit: '邀请码生命周期合格人数上限',
  registrationInviteOnly: '仅限邀请注册',
  inviteMinTierRank: '普通用户发码会员等级门槛',
  inviteQuotaUserMonthly: '普通用户每月邀请名额',
  inviteQuotaMerchantMonthly: '商家每月邀请名额',
  inviteCodeTtlDays: '邀请码有效期',
  // SPEC-MERCH-001 §12（F0）
  hotWindowDays: '自然热卖统计窗口天数',
  hotMinSales: '自然热卖最低销量门槛',
  hotTopPercent: '自然热卖分类前百分之比',
  hotRecomputeMinutes: '自然热卖重算周期（分钟）',
  hotRunTimeoutMinutes: '排名 run 超时回收分钟数',
  partnerSpendWindowDays: '合作伙伴自动授予窗口天数',
  partnerMinPromotionPoints: '合作伙伴自动授予净推广消费积分阈值',
  partnerEntitlementDays: '合作伙伴权益授予天数',
  aiProductCopilotDailyQuotaAdmin: '管理员每日 AI 整理次数',
  aiProductCopilotDailyQuotaMerchant: '商家每日 AI 整理次数',
  aiMerchantAgentDailyQuotaMerchant: '商家每日经营助手次数',
  csPreSalesMode: '售前客服开放模式（受保护，0=关闭/1=试点/2=全量）',
  csTrialMode: '客服免费试用开放模式（受保护，0=关闭/1=试点/2=全量）',
  csPaidPurchaseMode: '客服付费购买开放模式（受保护，0=关闭/1=试点/2=全量）',
  csAiDraftDailyQuotaMerchant: '单店每日免费 AI 起草次数',
  csAiDraftDailyQuotaPlatform: '平台每日免费 AI 起草总次数',
  csAiPreviewDailyQuotaMerchant: '单店每日免费 AI 预览次数',
  csAiPreviewDailyQuotaPlatform: '平台每日免费 AI 预览总次数',
  csAiUpstreamDailyBudgetMerchant: '单店每日客服 AI 上游尝试预算',
  csAiUpstreamDailyBudgetPlatform: '平台每日客服 AI 上游尝试总预算',
  csAiDebounceSec: '客服 AI 连续追问合并防抖秒数',
  csAiMaxDebounceWaitSec: '客服 AI 连续追问防饥饿最大等待秒数',
  csReceptionIdleTimeoutMin: '客服真人认领失联释放超时分钟数',
  csPreSalesMaxOpenPerBuyer: '单买家全站开放售前会话上限',
  csPreSalesBuyerRateLimitPerMin: '单买家售前消息每分钟频率上限',
  csAiBuyerDailyLimitPreSales: '单买家每日售前 AI 触发上限（跨店独立计）',
  csAiBuyerDailyLimitAfterSales: '单买家每日售后 AI 触发上限（跨店独立计，须不低于售前）',
  csAfterSalesBuyerRateLimitPerMin: '单买家售后 AI 补位每分钟频率上限（仅停 AI，不阻断发言）',
  csAiSuppressionConsecutiveLimit: '连续重复/无意义消息抑制转人工轮数上限',
  csAiSuppressionNoticeCooldownSec: '重复/无意义消息引导提示冷却秒数',
  csAiQuotaLowWatermarkPercent: '商家客服额度低水位告警比例百分比',
  csAiMerchantBurnWindowMin: '商家异常消耗熔断统计滑动窗口分钟数',
  csAiMerchantBurnMinCount: '商家异常消耗熔断最低触发消耗次数',
  csAiMerchantBurnPercentOfEntitlement: '商家异常消耗熔断占总权益百分比阈值',
  csAiMerchantBurnCooldownMin: '商家异常消耗熔断冷却恢复分钟数',
  aiChatSendStoreFalse: 'OpenAI Chat 兼容协议显式发送 store=false 开关',
  csReadReceiptsEnabled: '客服消息店铺级已读回执开关（0=停用/1=启用）',
}


/** 管理端配置项分组（中文），供配置页按组渲染。 */
export const systemConfigGroups: Record<SystemConfigKey, string> = {
  notificationEnabled: '通知',
  notificationExpiryDays: '通知',
  registerReward: '奖励发放',
  checkinReward: '奖励发放',
  checkinStreakReward3: '奖励发放',
  checkinStreakReward7: '奖励发放',
  checkinStreakReward14: '奖励发放',
  checkinStreakReward30: '奖励发放',
  checkinMonthlyReward: '奖励发放',
  checkinMakeupPrice: '奖励发放',
  checkinMakeupMonthlyLimit: '奖励发放',
  checkinRewardClaimDays: '奖励发放',
  checkinDeductMaxBps: '奖励发放',
  checkinPointsTtlDays: '奖励发放',
  inviteReward: '奖励发放',
  refreshTokenMaxAgeDays: '安全',
  defaultPageSize: '分页限制',
  maxPageSize: '分页限制',
  lowStockThreshold: '库存',
  memberTierSilverThreshold: '会员等级',
  memberTierGoldThreshold: '会员等级',
  memberTierPlatinumThreshold: '会员等级',
  memberTierSilverBonusBps: '会员等级',
  memberTierGoldBonusBps: '会员等级',
  memberTierPlatinumBonusBps: '会员等级',
  checkoutVerifyAmountThreshold: '安全',
  checkoutVerifyDailyThreshold: '安全',
  fileUrlTtlSeconds: '文件交付',
  fileAccessWindowDays: '文件交付',
  deliveryFileMaxMb: '文件交付',
  lowStockNotifyCooldownHours: '库存',
  autoCloseDays: '订单',
  fulfillmentSlaDays: '订单',
  acceptTimeoutHours: '订单',
  subscriptionRemindDays: '订单',
  autoProvisionMaxAttempts: '订单',
  registrationEnabled: '账户与注册',
  emailVerificationRequiredForValue: '账户与注册',
  growthRewardHoldDays: '奖励发放',
  referralInviterMinAgeDays: '账户与注册',
  referralDailyQualifiedLimit: '账户与注册',
  referralLifetimeQualifiedLimit: '账户与注册',
  registrationInviteOnly: '账户与注册',
  inviteMinTierRank: '账户与注册',
  inviteQuotaUserMonthly: '账户与注册',
  inviteQuotaMerchantMonthly: '账户与注册',
  inviteCodeTtlDays: '账户与注册',
  // SPEC-MERCH-001 §12（F0）
  hotWindowDays: '商品运营',
  hotMinSales: '商品运营',
  hotTopPercent: '商品运营',
  hotRecomputeMinutes: '商品运营',
  hotRunTimeoutMinutes: '商品运营',
  partnerSpendWindowDays: '商品运营',
  partnerMinPromotionPoints: '商品运营',
  partnerEntitlementDays: '商品运营',
  aiProductCopilotDailyQuotaAdmin: 'AI 辅助',
  aiProductCopilotDailyQuotaMerchant: 'AI 辅助',
  aiMerchantAgentDailyQuotaMerchant: 'AI 辅助',
  csPreSalesMode: 'AI 辅助',
  csTrialMode: 'AI 辅助',
  csPaidPurchaseMode: 'AI 辅助',
  csAiDraftDailyQuotaMerchant: 'AI 辅助',
  csAiDraftDailyQuotaPlatform: 'AI 辅助',
  csAiPreviewDailyQuotaMerchant: 'AI 辅助',
  csAiPreviewDailyQuotaPlatform: 'AI 辅助',
  csAiUpstreamDailyBudgetMerchant: 'AI 辅助',
  csAiUpstreamDailyBudgetPlatform: 'AI 辅助',
  csAiDebounceSec: 'AI 辅助',
  csAiMaxDebounceWaitSec: 'AI 辅助',
  csReceptionIdleTimeoutMin: 'AI 辅助',
  csPreSalesMaxOpenPerBuyer: 'AI 辅助',
  csPreSalesBuyerRateLimitPerMin: 'AI 辅助',
  csAiBuyerDailyLimitPreSales: 'AI 辅助',
  csAiBuyerDailyLimitAfterSales: 'AI 辅助',
  csAfterSalesBuyerRateLimitPerMin: 'AI 辅助',
  csAiSuppressionConsecutiveLimit: 'AI 辅助',
  csAiSuppressionNoticeCooldownSec: 'AI 辅助',
  csAiQuotaLowWatermarkPercent: 'AI 辅助',
  csAiMerchantBurnWindowMin: 'AI 辅助',
  csAiMerchantBurnMinCount: 'AI 辅助',
  csAiMerchantBurnPercentOfEntitlement: 'AI 辅助',
  csAiMerchantBurnCooldownMin: 'AI 辅助',
  aiChatSendStoreFalse: 'AI 辅助',
  csReadReceiptsEnabled: 'AI 辅助',
}


/** 可选单位标注。 */
export const systemConfigUnits: Partial<Record<SystemConfigKey, string>> = {
  notificationExpiryDays: '天',
  registerReward: '积分',
  checkinReward: '积分',
  checkinStreakReward3: '积分',
  checkinStreakReward7: '积分',
  checkinStreakReward14: '积分',
  checkinStreakReward30: '积分',
  checkinMonthlyReward: '积分',
  checkinMakeupPrice: '积分',
  checkinMakeupMonthlyLimit: '次',
  checkinRewardClaimDays: '天',
  checkinDeductMaxBps: 'bps',
  checkinPointsTtlDays: '天',
  inviteReward: '积分',
  refreshTokenMaxAgeDays: '天',
  defaultPageSize: '条/页',
  maxPageSize: '条/页',
  lowStockThreshold: '件',
  memberTierSilverThreshold: '积分',
  memberTierGoldThreshold: '积分',
  memberTierPlatinumThreshold: '积分',
  memberTierSilverBonusBps: 'bps',
  memberTierGoldBonusBps: 'bps',
  memberTierPlatinumBonusBps: 'bps',
  checkoutVerifyAmountThreshold: '积分',
  checkoutVerifyDailyThreshold: '积分',
  fileUrlTtlSeconds: '秒',
  fileAccessWindowDays: '天',
  deliveryFileMaxMb: 'MB',
  lowStockNotifyCooldownHours: '小时',
  autoCloseDays: '天',
  fulfillmentSlaDays: '天',
  acceptTimeoutHours: '小时',
  subscriptionRemindDays: '天',
  autoProvisionMaxAttempts: '次',
  emailVerificationRequiredForValue: '开关（0/1）',
  growthRewardHoldDays: '天',
  referralInviterMinAgeDays: '天',
  referralDailyQualifiedLimit: '人/日',
  referralLifetimeQualifiedLimit: '人',
  registrationInviteOnly: '开关（0/1）',
  inviteMinTierRank: '等级序号',
  inviteQuotaUserMonthly: '枚/月',
  inviteQuotaMerchantMonthly: '枚/月',
  inviteCodeTtlDays: '天',
  // SPEC-MERCH-001 §12（F0）
  hotWindowDays: '天',
  hotMinSales: '单',
  hotTopPercent: '%',
  hotRecomputeMinutes: '分钟',
  hotRunTimeoutMinutes: '分钟',
  partnerSpendWindowDays: '天',
  partnerMinPromotionPoints: '积分',
  partnerEntitlementDays: '天',
  aiProductCopilotDailyQuotaAdmin: '次/日',
  aiProductCopilotDailyQuotaMerchant: '次/日',
  aiMerchantAgentDailyQuotaMerchant: '次/日',
  csPreSalesMode: '模式（0/1/2）',
  csTrialMode: '模式（0/1/2）',
  csPaidPurchaseMode: '模式（0/1/2）',
  csAiDraftDailyQuotaMerchant: '次/日',
  csAiDraftDailyQuotaPlatform: '次/日',
  csAiPreviewDailyQuotaMerchant: '次/日',
  csAiPreviewDailyQuotaPlatform: '次/日',
  csAiUpstreamDailyBudgetMerchant: '次/日',
  csAiUpstreamDailyBudgetPlatform: '次/日',
  csAiDebounceSec: '秒',
  csAiMaxDebounceWaitSec: '秒',
  csReceptionIdleTimeoutMin: '分钟',
  csPreSalesMaxOpenPerBuyer: '个',
  csPreSalesBuyerRateLimitPerMin: '条/分',
  csAiBuyerDailyLimitPreSales: '次/日',
  csAiBuyerDailyLimitAfterSales: '次/日',
  csAfterSalesBuyerRateLimitPerMin: '条/分',
  csAiSuppressionConsecutiveLimit: '轮',
  csAiSuppressionNoticeCooldownSec: '秒',
  csAiQuotaLowWatermarkPercent: '%',
  csAiMerchantBurnWindowMin: '分钟',
  csAiMerchantBurnMinCount: '次',
  csAiMerchantBurnPercentOfEntitlement: '%',
  csAiMerchantBurnCooldownMin: '分钟',
  aiChatSendStoreFalse: '开关（0/1）',
  csReadReceiptsEnabled: '开关（0/1）',
}


const BONUS_BPS_HINT = '万分比，10000=100%；例如 500 表示额外 +5%'

/** 可选填写提示，配置页用于校验说明。 */
export const systemConfigHints: Partial<Record<SystemConfigKey, string>> = {
  notificationEnabled: '保存后对后续请求和通知写入生效；不删除已有通知，不影响验证码等业务邮件。',
  notificationExpiryDays: '1–365 天，仅影响之后创建的通知；已有通知的到期时间保持不变。',
  checkinDeductMaxBps: '万分比，10000=100%；2000 表示单笔最多用纽粒抵扣 20%，上限 5000（50%），0 = 暂停纽粒抵扣。仅影响配置保存后的新订单。',
  checkinPointsTtlDays: '自发放日次日上海零点起滚动计算的自然天数；180 表示 180 天后到期，0 = 永不过期。仅影响配置保存后新发放的纽粒。',
  refreshTokenMaxAgeDays: '控制新签发与续签的滑动闲置有效期；会话绝对上限按角色强制封顶（管理员 ≤ 7 天，普通用户/商家 30–90 天）',
  defaultPageSize: '列表接口未显式传 pageSize 时使用，需 ≤ 最大分页大小',
  maxPageSize: '请求 pageSize 超过该值会被拒绝或截断',
  lowStockThreshold: '即时库存商品可用库存 ≤ 该值时触发低库存预警',
  memberTierSilverThreshold: '需满足 银卡 < 金卡 < 铂金',
  memberTierGoldThreshold: '需满足 银卡 < 金卡 < 铂金',
  memberTierPlatinumThreshold: '需满足 银卡 < 金卡 < 铂金',
  memberTierSilverBonusBps: BONUS_BPS_HINT,
  memberTierGoldBonusBps: BONUS_BPS_HINT,
  memberTierPlatinumBonusBps: BONUS_BPS_HINT,
  checkoutVerifyAmountThreshold: '单笔兑换金额 ≥ 该值时要求输入登录密码确认；0 表示关闭',
  checkoutVerifyDailyThreshold: '当日已成交累计 + 本单 ≥ 该值时要求输入登录密码确认；0 表示关闭',
  fileUrlTtlSeconds: '签名一经签出在有效期内无法撤销，建议保持短时；上限 3600',
  fileAccessWindowDays: '从交付时刻起算；0 表示不限窗口',
  deliveryFileMaxMb: '上限 100（与 Nginx 上传路由的 100MB 限制一致，提额需同步修改 Nginx）',
  lowStockNotifyCooldownHours: '规格持续低库存时的邮件重发间隔；0 表示进入低位只发一次；上限 720',
  autoCloseDays: '买家未确认时交付后自动关闭并结算的天数；1–90，交付时冻结，仅影响之后交付的订单',
  fulfillmentSlaDays: '下单后商家须完成人工履约的天数；1–90，仅影响新订单',
  acceptTimeoutHours: '下单后商家须接单的小时数，超时自动取消并退还积分；1–168，仅影响新订单',
  subscriptionRemindDays: '到期前 N 天邮件提醒买家；0 = 关闭到期前提醒；上限 30',
  autoProvisionMaxAttempts: '固定退避档 1m/5m/15m/1h/6h，上限 5；0 = 暂停外呼（只建任务，不转状态），已有任务恢复后按退避继续',
  registrationEnabled: '关闭后仅阻止新账号自助注册；现有账号仍可登录。',
  emailVerificationRequiredForValue: '1 = 未验证邮箱不能下单、签到等价值操作；0 = 保持兼容。',
  growthRewardHoldDays: '邮箱验证后等待 N 天再发放注册和邀请奖励；0 = 即时发放，会提高滥用风险。',
  referralInviterMinAgeDays: '邀请码仅在邀请人账户年龄达到该值后才能建立新的邀请关系。',
  referralDailyQualifiedLimit: '每位邀请人每个上海自然日最多合格人数；0 = 暂停后续邀请资格，非 0 时不得超过生命周期上限。',
  referralLifetimeQualifiedLimit: '每位邀请人生命周期最多合格人数；0 = 暂停后续邀请资格。',
  registrationInviteOnly: '1 = 注册必须携带有效邀请码；0 = 邀请码可选。',
  inviteMinTierRank: '普通用户生成邀请码的最低会员等级：0 = 不限，1 = 银卡，2 = 金卡，3 = 铂金。',
  inviteQuotaUserMonthly: '普通合格用户每个上海自然月可生成的邀请码数；生成即消耗，过期不返还；0 = 暂停普通用户发码。',
  inviteQuotaMerchantMonthly: '商家每个上海自然月可生成的邀请码数；生成即消耗，过期不返还；0 = 暂停商家发码。',
  inviteCodeTtlDays: '邀请码自生成起的有效天数（1–90），过期未用不返还名额。',
  // SPEC-MERCH-001 §12（F0）：整数范围与 DB CHECK 一致。
  hotWindowDays: '自然热卖统计窗口 1–365 天',
  hotMinSales: '自然热卖最低销量门槛 1–100000',
  hotTopPercent: '自然热卖分类前百分之比 1–100',
  hotRecomputeMinutes: '自然热卖重算周期 10–1440 分钟',
  hotRunTimeoutMinutes: '排名 run 超时回收 10–1440 分钟',
  partnerSpendWindowDays: '合作伙伴自动授予窗口 1–365 天',
  partnerMinPromotionPoints: '合作伙伴自动授予净推广消费积分阈值 1–2000000000',
  partnerEntitlementDays: '合作伙伴权益授予 1–365 天',
  aiProductCopilotDailyQuotaAdmin: '每位管理员每个北京自然日的调用次数；0 = 管理员不可使用；上限 1000',
  aiProductCopilotDailyQuotaMerchant: '每位商家账号每个北京自然日的调用次数；0 = 商家不可使用；上限 1000',
  aiMerchantAgentDailyQuotaMerchant: '每位商家账号每个北京自然日可发起的经营助手任务次数，与 AI 整理额度分开计算；0 = 不可使用；上限 1000',
  csPreSalesMode: '受保护三态开关（0=关闭，1=仅试点店铺，2=全量）；禁止通过通用配置接口修改，须通过客服发布控制接口在平台配置锁内联动更新',
  csTrialMode: '受保护三态开关（0=关闭，1=仅试点店铺，2=全量）；禁止通过通用配置接口修改，须通过客服发布控制接口在平台配置锁内联动更新',
  csPaidPurchaseMode: '受保护三态开关（0=关闭，1=仅试点店铺，2=全量）；开启前须保证对应售前与 AI 总开关已覆盖目标范围，禁止通过通用配置接口修改',
  csAiDraftDailyQuotaMerchant: '单店每个北京自然日免费 AI 引导起草次数；0 = 暂停；上限 1000',
  csAiDraftDailyQuotaPlatform: '平台每个北京自然日免费 AI 引导起草总次数；0 = 暂停；上限 100000',
  csAiPreviewDailyQuotaMerchant: '单店每个北京自然日免费 AI 预览测试次数；0 = 暂停；上限 1000',
  csAiPreviewDailyQuotaPlatform: '平台每个北京自然日免费 AI 预览测试总次数；0 = 暂停；上限 100000',
  csAiUpstreamDailyBudgetMerchant: '单店每个北京自然日客服 AI 上游调用尝试预算；0 = 暂停；上限 100000',
  csAiUpstreamDailyBudgetPlatform: '平台每个北京自然日客服 AI 上游调用尝试总预算；0 = 暂停；上限 1000000',
  csAiDebounceSec: '买家连续追问合并等待秒数（0–60 秒，默认 5 秒，不得大于防饥饿上限）',
  csAiMaxDebounceWaitSec: '买家持续连发追问时自本轮首条有效消息起的最长防抖等待上限（5–120 秒，默认 20 秒，须 ≥ 防抖秒数）',
  csReceptionIdleTimeoutMin: '真人认领存在未回应买家消息时释放回待人工的超时分钟数（1–1440 分钟，默认 15 分钟）',
  csPreSalesMaxOpenPerBuyer: '单买家全站逻辑有效 open 售前会话上限（1–50 个，默认 10 个）',
  csPreSalesBuyerRateLimitPerMin: '单买家在售前渠道每分钟最多发送的消息条数（1–120 条/分，默认 12 条/分）',
  csAiBuyerDailyLimitPreSales: '单买家每个北京自然日跨店售前 AI 外呼许可上限（1–500，默认 20，不设权益占比上限）',
  csAiBuyerDailyLimitAfterSales: '单买家每个北京自然日跨店售后 AI 外呼许可上限（1–1000，默认 50，须 ≥ 售前上限）',
  csAfterSalesBuyerRateLimitPerMin: '单买家每分钟售后消息超过该阈值后仅停止 AI 补位，绝不返回 429 或阻塞人工发言/举证/介入（1–300，默认 30）',
  csAiSuppressionConsecutiveLimit: '同会话连续触发重复/无意义消息模板降级达到该轮数后转人工（1–20 轮，默认 3 轮）',
  csAiSuppressionNoticeCooldownSec: '同会话重复/无意义消息引导系统事件最小间隔冷却秒数（10–3600 秒，默认 60 秒）',
  csAiQuotaLowWatermarkPercent: '商家当前权益剩余有效回复首次穿越总权益该百分比时发送一次店主低水位告警（1–99%，默认 20%）',
  csAiMerchantBurnWindowMin: '商家异常消耗熔断滑动统计窗口分钟数（1–1440 分钟，默认 10 分钟）',
  csAiMerchantBurnMinCount: '商家异常消耗熔断最低窗口消耗次数阈值（1–10000 次，默认 15 次）',
  csAiMerchantBurnPercentOfEntitlement: '商家异常消耗熔断窗口消耗占总权益百分比阈值（1–100%，默认 30%）',
  csAiMerchantBurnCooldownMin: '商家异常消耗熔断触发后自动进入半开探测前的冷却分钟数（1–1440 分钟，默认 30 分钟）',
  aiChatSendStoreFalse: '1 = openai_chat 请求显式发送 store=false；0 = 省略该字段以兼容第三方网关（默认 0；Responses 始终发送 store=false）',
  csReadReceiptsEnabled: '1 = 启用买家侧「商家已读」回执推进与展示；0 = 紧急停用（不推进新回执、不推送回执 sync、买家侧隐藏已读标记，不影响未读计数）',
}


type ConfigClient = typeof prisma | Prisma.TransactionClient

interface SystemConfigRow {
  value: number
  updatedAt: Date
  updatedBy: number | null
}

export function isSystemConfigKey(key: string): key is SystemConfigKey {
  return systemConfigKeys.includes(key as SystemConfigKey)
}

export function assertSystemConfigKey(key: string): asserts key is SystemConfigKey {
  if (!isSystemConfigKey(key)) {
    throw badRequest('未知系统配置项')
  }
}

/**
 * 布尔语义配置项：值域恰为 {0,1}。
 *
 * 单列一张表而不是用"非负整数 + 前端自觉"表达——把 2 写进 registrationEnabled
 * 会让"开关是否开启"取决于读取方的判定习惯（>0? ===1?），是典型的静默歧义。
 * 写入侧一律拒绝，读取侧再按 `=== 1` fail-closed（REG-02 / C2）。
 */
const BOOLEAN_CONFIG_KEYS = [
  'notificationEnabled',
  'registrationEnabled',
  'emailVerificationRequiredForValue',
  'registrationInviteOnly',
  'aiChatSendStoreFalse',
  'csReadReceiptsEnabled',
] as const

/** 整数区间配置项。`min` 缺省为 0；每个键都必须有显式 `max`。 */
type RangeConfigEntry = { min?: number; max: number; message: string }

/**
 * 奖励/门槛类积分配置的上限。PointAccount 硬顶是 2_000_000_000（见
 * points/checkedMutation.ts）；单次奖励远小于硬顶才不会让少数账户几次签到就
 * 触顶、并把排行榜/会员等级统计撑爆。审计（2026-09）实测 checkinReward 曾可
 * 写入 999999999，因此这里给出显式常量而不是沿用「非负整数」。
 */
export const MAX_REWARD_POINTS = 1_000_000
const MAX_THRESHOLD_POINTS = 2_000_000_000

/**
 * 全部整数配置项的取值区间：写入侧 assertSystemConfigValue 逐键校验，读取侧
 * 通过 GET /admin/config 的 min/max 字段下发给管理端表单，前后端共用同一张表。
 * 布尔开关（BOOLEAN_CONFIG_KEYS）固定为 0..1。
 */
const RANGE_CONFIG_KEYS = {
  notificationExpiryDays: { min: 1, max: 365, message: '通知保留天数必须在 1–365 天之间' },
  registerReward: { max: MAX_REWARD_POINTS, message: `注册奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinReward: { max: MAX_REWARD_POINTS, message: `签到奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinStreakReward3: { max: MAX_REWARD_POINTS, message: `连签奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinStreakReward7: { max: MAX_REWARD_POINTS, message: `连签奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinStreakReward14: { max: MAX_REWARD_POINTS, message: `连签奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinStreakReward30: { max: MAX_REWARD_POINTS, message: `连签奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinMonthlyReward: { max: MAX_REWARD_POINTS, message: `全勤奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  checkinMakeupPrice: { min: 1, max: MAX_REWARD_POINTS, message: `补签价格必须在 1..${MAX_REWARD_POINTS} 积分之间` },
  checkinMakeupMonthlyLimit: { max: 31, message: '每月补签次数必须在 0..31 之间（0 = 关闭补签）' },
  checkinRewardClaimDays: { min: 1, max: 90, message: '奖励待领取有效期必须在 1..90 天之间' },
  checkinDeductMaxBps: { max: 5000, message: '纽粒最高抵扣比例必须在 0..5000 bps（0%–50%）之间' },
  checkinPointsTtlDays: { max: 3650, message: '纽粒滚动有效期必须在 0..3650 天之间（0 = 永不过期）' },
  inviteReward: { max: MAX_REWARD_POINTS, message: `邀请奖励必须在 0..${MAX_REWARD_POINTS} 积分之间` },
  // 0 = 回退到环境默认（getRefreshTokenMaxAgeMs）。
  refreshTokenMaxAgeDays: { max: 365, message: 'Refresh Token 有效天数必须在 0..365 之间（0 = 使用默认）' },
  // 0 = 回退到 businessRegistry 内置值（resolvePagination）。
  defaultPageSize: { max: MAX_CONFIGURABLE_PAGE_SIZE, message: '列表默认分页大小必须在 0..500 之间（0 = 使用内置默认）' },
  maxPageSize: { max: MAX_CONFIGURABLE_PAGE_SIZE, message: '列表最大分页大小必须在 0..500 之间（0 = 使用内置上限）' },
  lowStockThreshold: { max: 1_000_000, message: '低库存提醒阈值必须在 0..1000000 之间' },
  memberTierSilverThreshold: { max: MAX_THRESHOLD_POINTS, message: `会员等级门槛必须在 0..${MAX_THRESHOLD_POINTS} 积分之间` },
  memberTierGoldThreshold: { max: MAX_THRESHOLD_POINTS, message: `会员等级门槛必须在 0..${MAX_THRESHOLD_POINTS} 积分之间` },
  memberTierPlatinumThreshold: { max: MAX_THRESHOLD_POINTS, message: `会员等级门槛必须在 0..${MAX_THRESHOLD_POINTS} 积分之间` },
  memberTierSilverBonusBps: { max: 10_000, message: '银卡加成基点必须是 0..10000 之间的整数' },
  memberTierGoldBonusBps: { max: 10_000, message: '金卡加成基点必须是 0..10000 之间的整数' },
  memberTierPlatinumBonusBps: { max: 10_000, message: '铂金加成基点必须是 0..10000 之间的整数' },
  // 0 = 关闭该维度；上限 = 积分硬顶（阈值再大等于关闭）。
  checkoutVerifyAmountThreshold: { max: MAX_THRESHOLD_POINTS, message: `单笔兑换密码确认阈值必须在 0..${MAX_THRESHOLD_POINTS} 之间（0 = 关闭）` },
  checkoutVerifyDailyThreshold: { max: MAX_THRESHOLD_POINTS, message: `当日累计兑换密码确认阈值必须在 0..${MAX_THRESHOLD_POINTS} 之间（0 = 关闭）` },
  // P5：签名有效期设上限——presigned URL 一经签出无法撤销，长 TTL 直接
  // 放大"链接被转发"的暴露窗口；0/负值也无意义。
  fileUrlTtlSeconds: { min: 30, max: 3600, message: '签名链接有效期必须在 30–3600 秒之间' },
  // 0 = 不限窗口。
  fileAccessWindowDays: { max: 365, message: '买家下载窗口必须在 0..365 天之间（0 = 不限）' },
  // 上限锁死 100：Nginx 对上传路由的 client_max_body_size 固定 100m，
  // 后台放开更大值只会让请求在反代处 413（评审 P1）。要提额必须同时改
  // Nginx 与此处（见 nginx.conf 上传 location 的注释）。
  deliveryFileMaxMb: { min: 1, max: 100, message: '交付文件大小上限必须在 1–100 MB 之间（Nginx 上传路由限制为 100MB）' },
  // P5.5：冷却上限 30 天——更长等于事实上关闭重发，直接填 0 表达该意图。
  lowStockNotifyCooldownHours: { max: 720, message: '低库存邮件重发冷却必须在 0–720 小时之间（0 = 不重发）' },
  // P6a：0/负值会立即关单或立即超时，超长等于关闭机制——都拒绝。
  autoCloseDays: { min: 1, max: 90, message: '订单计时配置必须在 1–90 天之间' },
  fulfillmentSlaDays: { min: 1, max: 90, message: '订单计时配置必须在 1–90 天之间' },
  acceptTimeoutHours: { min: 1, max: 168, message: '接单期限必须在 1–168 小时之间' },
  subscriptionRemindDays: { max: 30, message: '订阅到期提醒提前天数必须在 0–30 之间（0 = 关闭到期前提醒）' },
  // P7b：退避表只有五档，放开更大值只会让任务在最后一档上打转（硬验收 ⑥）。
  autoProvisionMaxAttempts: { max: 5, message: '自动开通尝试次数必须在 0–5 之间（0 = 暂停外呼）' },
  growthRewardHoldDays: {
    max: 30,
    message: '奖励冷静期必须在 0..30 天之间',
  },
  referralInviterMinAgeDays: {
    max: 365,
    message: '邀请码邀请人最小账户年龄必须在 0..365 天之间',
  },
  referralDailyQualifiedLimit: {
    max: 100,
    message: '邀请码每日合格人数上限必须在 0..100 人之间（0 = 暂停资格）',
  },
  referralLifetimeQualifiedLimit: {
    max: 10_000,
    message: '邀请码生命周期合格人数上限必须在 0..10000 人之间（0 = 暂停资格）',
  },
  inviteMinTierRank: {
    max: 3,
    message: '发码会员等级门槛必须在 0..3 之间（0 = 不限，3 = 铂金）',
  },
  inviteQuotaUserMonthly: {
    max: 1_000,
    message: '普通用户每月邀请名额必须在 0..1000 枚之间（0 = 暂停发码）',
  },
  inviteQuotaMerchantMonthly: {
    max: 1_000,
    message: '商家每月邀请名额必须在 0..1000 枚之间（0 = 暂停发码）',
  },
  // SPEC-INVITE-001 IV-11：0/负值等于生成即失效，超长有效期抵消一次性收敛。
  inviteCodeTtlDays: { min: 1, max: 90, message: '邀请码有效期必须在 1–90 天之间' },
  // SPEC-MERCH-001 §12（F0）：整数范围与 DB CHECK 完全一致。
  hotWindowDays: { min: 1, max: 365, message: '自然热卖统计窗口必须在 1..365 天之间' },
  hotMinSales: { min: 1, max: 100_000, message: '自然热卖最低销量门槛必须在 1..100000 之间' },
  hotTopPercent: { min: 1, max: 100, message: '自然热卖分类前百分之比必须在 1..100 之间' },
  hotRecomputeMinutes: { min: 10, max: 1440, message: '自然热卖重算周期必须在 10..1440 分钟之间' },
  hotRunTimeoutMinutes: { min: 10, max: 1440, message: '排名 run 超时回收必须在 10..1440 分钟之间' },
  partnerSpendWindowDays: { min: 1, max: 365, message: '合作伙伴自动授予窗口必须在 1..365 天之间' },
  partnerMinPromotionPoints: { min: 1, max: 2_000_000_000, message: '合作伙伴净推广消费积分阈值必须在 1..2000000000 之间' },
  partnerEntitlementDays: { min: 1, max: 365, message: '合作伙伴权益授予天数必须在 1..365 天之间' },
  // 1000 只是防误配置的安全边界，不是业务默认值（SPEC-AI-001 §11.2）。
  aiProductCopilotDailyQuotaAdmin: { max: 1000, message: '管理员每日 AI 整理次数必须在 0..1000 之间（0 = 不可使用）' },
  aiProductCopilotDailyQuotaMerchant: { max: 1000, message: '商家每日 AI 整理次数必须在 0..1000 之间（0 = 不可使用）' },
  aiMerchantAgentDailyQuotaMerchant: { max: 1000, message: '商家每日经营助手次数必须在 0..1000 之间（0 = 不可使用）' },
  csPreSalesMode: { max: 2, message: '售前客服开放模式必须为 0（off）、1（pilot）或 2（all）' },
  csTrialMode: { max: 2, message: '客服免费试用开放模式必须为 0（off）、1（pilot）或 2（all）' },
  csPaidPurchaseMode: { max: 2, message: '客服付费购买开放模式必须为 0（off）、1（pilot）或 2（all）' },
  csAiDraftDailyQuotaMerchant: { max: 1000, message: '单店每日免费 AI 起草次数必须在 0..1000 之间' },
  csAiDraftDailyQuotaPlatform: { max: 100_000, message: '平台每日免费 AI 起草总次数必须在 0..100000 之间' },
  csAiPreviewDailyQuotaMerchant: { max: 1000, message: '单店每日免费 AI 预览次数必须在 0..1000 之间' },
  csAiPreviewDailyQuotaPlatform: { max: 100_000, message: '平台每日免费 AI 预览总次数必须在 0..100000 之间' },
  csAiUpstreamDailyBudgetMerchant: { max: 100_000, message: '单店每日客服 AI 上游预算必须在 0..100000 之间' },
  csAiUpstreamDailyBudgetPlatform: { max: 1_000_000, message: '平台每日客服 AI 上游总预算必须在 0..1000000 之间' },
  csAiDebounceSec: { max: 60, message: '客服 AI 追问防抖秒数必须在 0..60 之间' },
  csAiMaxDebounceWaitSec: { min: 5, max: 120, message: '客服 AI 防饥饿等待上限必须在 5..120 秒之间' },
  csReceptionIdleTimeoutMin: { min: 1, max: 1440, message: '真人认领失联超时必须在 1..1440 分钟之间' },
  csPreSalesMaxOpenPerBuyer: { min: 1, max: 50, message: '单买家开放售前上限必须在 1..50 之间' },
  csPreSalesBuyerRateLimitPerMin: { min: 1, max: 120, message: '买家售前每分钟消息上限必须在 1..120 之间' },
  csAiBuyerDailyLimitPreSales: { min: 1, max: 500, message: '单买家售前 AI 日限额必须在 1..500 之间' },
  csAiBuyerDailyLimitAfterSales: { min: 1, max: 1000, message: '单买家售后 AI 日限额必须在 1..1000 之间' },
  csAfterSalesBuyerRateLimitPerMin: { min: 1, max: 300, message: '售后 AI 补位分钟频控阈值必须在 1..300 之间' },
  csAiSuppressionConsecutiveLimit: { min: 1, max: 20, message: '连续无意义消息抑制转人工轮数必须在 1..20 之间' },
  csAiSuppressionNoticeCooldownSec: { min: 10, max: 3600, message: '无意义消息引导提示冷却必须在 10..3600 秒之间' },
  csAiQuotaLowWatermarkPercent: { min: 1, max: 99, message: '商家额度低水位告警比例必须在 1..99% 之间' },
  csAiMerchantBurnWindowMin: { min: 1, max: 1440, message: '商家异常消耗统计窗口必须在 1..1440 分钟之间' },
  csAiMerchantBurnMinCount: { min: 1, max: 10_000, message: '商家异常消耗最低触发次数必须在 1..10000 之间' },
  csAiMerchantBurnPercentOfEntitlement: { min: 1, max: 100, message: '商家异常消耗触发占比必须在 1..100% 之间' },
  csAiMerchantBurnCooldownMin: { min: 1, max: 1440, message: '商家异常消耗熔断冷却必须在 1..1440 分钟之间' },
} as const satisfies Partial<Record<SystemConfigKey, RangeConfigEntry>>

type RangedConfigKey = keyof typeof RANGE_CONFIG_KEYS
type BooleanConfigKey = typeof BOOLEAN_CONFIG_KEYS[number]

// 编译期保证：每个配置键要么在区间表里，要么是布尔开关——新增键漏配上限
// 会直接编译失败，而不是像审计前那样静默接受任意大整数。
type UnboundedKey = Exclude<SystemConfigKey, RangedConfigKey | BooleanConfigKey>
const _everyKeyIsBounded: UnboundedKey extends never ? true : never = true
void _everyKeyIsBounded

export type SystemConfigBounds = { min: number; max: number }

/** 每个配置键的取值区间（含布尔开关的 0..1），供管理端表单与测试对齐。 */
export const systemConfigBounds: Record<SystemConfigKey, SystemConfigBounds> = Object.fromEntries(
  systemConfigKeys.map(key => {
    if ((BOOLEAN_CONFIG_KEYS as readonly string[]).includes(key)) return [key, { min: 0, max: 1 }]
    const range: RangeConfigEntry = RANGE_CONFIG_KEYS[key as RangedConfigKey]
    return [key, { min: range.min ?? 0, max: range.max }]
  }),
) as Record<SystemConfigKey, SystemConfigBounds>

function isBooleanConfigKey(key: SystemConfigKey): boolean {
  return (BOOLEAN_CONFIG_KEYS as readonly string[]).includes(key)
}

export function assertSystemConfigValue(key: SystemConfigKey, value: number) {
  if (!Number.isInteger(value) || value < 0) {
    throw badRequest('配置值必须是非负整数')
  }
  if (isBooleanConfigKey(key) && value > 1) {
    throw badRequest('该开关只接受 0（关闭）或 1（开启）')
  }
  const range: RangeConfigEntry | undefined = RANGE_CONFIG_KEYS[key as keyof typeof RANGE_CONFIG_KEYS]
  if (range && ((range.min !== undefined && value < range.min) || value > range.max)) {
    throw badRequest(range.message)
  }
}

function isTierKey(key: SystemConfigKey): key is TierKey {
  return (TIER_KEYS as readonly string[]).includes(key)
}

const REFERRAL_QUOTA_KEYS = [
  'referralDailyQualifiedLimit',
  'referralLifetimeQualifiedLimit',
] as const

type ReferralQuotaKey = typeof REFERRAL_QUOTA_KEYS[number]

function isReferralQuotaKey(key: SystemConfigKey): key is ReferralQuotaKey {
  return (REFERRAL_QUOTA_KEYS as readonly string[]).includes(key)
}

const CS_DEBOUNCE_GROUP_KEYS = [
  'csAiDebounceSec',
  'csAiMaxDebounceWaitSec',
] as const

type CsDebounceGroupKey = typeof CS_DEBOUNCE_GROUP_KEYS[number]

function isCsDebounceGroupKey(key: SystemConfigKey): key is CsDebounceGroupKey {
  return (CS_DEBOUNCE_GROUP_KEYS as readonly string[]).includes(key)
}

const CS_BUYER_DAILY_LIMIT_GROUP_KEYS = [
  'csAiBuyerDailyLimitPreSales',
  'csAiBuyerDailyLimitAfterSales',
] as const

type CsBuyerDailyLimitGroupKey = typeof CS_BUYER_DAILY_LIMIT_GROUP_KEYS[number]

function isCsBuyerDailyLimitGroupKey(key: SystemConfigKey): key is CsBuyerDailyLimitGroupKey {
  return (CS_BUYER_DAILY_LIMIT_GROUP_KEYS as readonly string[]).includes(key)
}

const SYSTEM_CONFIG_CROSS_KEY_LOCK_CLASS = 20261222

/** Runtime lower-bound guard: effectiveMaxWait = max(csAiMaxDebounceWaitSec, debounceSec). */
export function computeEffectiveMaxDebounceWaitSec(debounceSec: number, maxDebounceWaitSec: number): number {
  return Math.max(Math.max(0, maxDebounceWaitSec), Math.max(0, debounceSec))
}

/**
 * Safe runtime resolver for buyer per-channel daily AI limits (design.md §2.8.1 & P1-01):
 * If legacy/out-of-band DB rows violate `afterSales >= preSales` (or are < 1), reject the
 * illegal pair as a whole and fall back to verified safe defaults `{ preSales: 20, afterSales: 50 }`
 * without mutating unrelated valid keys or using `Math.min()`.
 */
export function resolveSafeCsBuyerDailyLimits(raw: {
  preSales: number
  afterSales: number
}): { preSales: number; afterSales: number; fellBackToDefaults: boolean } {
  const preValid = Number.isInteger(raw.preSales) && raw.preSales >= 1 && raw.preSales <= 500
  const afterValid = Number.isInteger(raw.afterSales) && raw.afterSales >= 1 && raw.afterSales <= 1000
  if (!preValid || !afterValid || raw.afterSales < raw.preSales) {
    return {
      preSales: systemConfigDefaults.csAiBuyerDailyLimitPreSales,
      afterSales: systemConfigDefaults.csAiBuyerDailyLimitAfterSales,
      fellBackToDefaults: true,
    }
  }
  return {
    preSales: raw.preSales,
    afterSales: raw.afterSales,
    fellBackToDefaults: false,
  }
}

export async function getSafeCsBuyerDailyLimits(
  tx?: Pick<Prisma.TransactionClient, 'systemConfig'>,
): Promise<{ preSales: number; afterSales: number; fellBackToDefaults: boolean }> {
  const values = await getSystemConfigValues(
    ['csAiBuyerDailyLimitPreSales', 'csAiBuyerDailyLimitAfterSales'],
    tx,
  )
  return resolveSafeCsBuyerDailyLimits({
    preSales: values.csAiBuyerDailyLimitPreSales,
    afterSales: values.csAiBuyerDailyLimitAfterSales,
  })
}

interface EffectiveTierConfig {
  silver: number
  gold: number
  platinum: number
  silverBps: number
  goldBps: number
  platinumBps: number
}

async function loadEffectiveTierConfig(
  tx: Prisma.TransactionClient,
  override?: { key: TierKey; value: number }
): Promise<EffectiveTierConfig> {
  const rows = await tx.systemConfig.findMany({
    where: { key: { in: [...TIER_KEYS] } },
    select: { key: true, value: true },
  })
  const byKey = new Map(rows.map(row => [row.key, row.value]))
  const get = (k: TierKey): number =>
    override && override.key === k
      ? override.value
      : byKey.get(k) ?? systemConfigDefaults[k]
  return {
    silver: get('memberTierSilverThreshold'),
    gold: get('memberTierGoldThreshold'),
    platinum: get('memberTierPlatinumThreshold'),
    silverBps: get('memberTierSilverBonusBps'),
    goldBps: get('memberTierGoldBonusBps'),
    platinumBps: get('memberTierPlatinumBonusBps'),
  }
}

function assertTierConfigValid(effective: EffectiveTierConfig) {
  if (!(effective.silver < effective.gold && effective.gold < effective.platinum)) {
    throw badRequest('会员等级阈值必须满足 银卡 < 金卡 < 铂金')
  }
  const bpsEntries: Array<[string, number]> = [
    ['银卡加成', effective.silverBps],
    ['金卡加成', effective.goldBps],
    ['铂金加成', effective.platinumBps],
  ]
  for (const [name, value] of bpsEntries) {
    if (!Number.isInteger(value) || value < 0 || value > 10000) {
      throw badRequest(`${name}基点必须是 0..10000 之间的整数`)
    }
  }
}

interface EffectiveReferralQuotaConfig {
  daily: number
  lifetime: number
}

/**
 * Reads both related values through the same transaction that will write the
 * update. This avoids validating against a stale process-local/default view.
 */
async function loadEffectiveReferralQuotaConfig(
  tx: Prisma.TransactionClient,
  override?: { key: ReferralQuotaKey; value: number }
): Promise<EffectiveReferralQuotaConfig> {
  const rows = await tx.systemConfig.findMany({
    where: { key: { in: [...REFERRAL_QUOTA_KEYS] } },
    select: { key: true, value: true },
  })
  const byKey = new Map(rows.map(row => [row.key, row.value]))
  const get = (key: ReferralQuotaKey): number =>
    override && override.key === key
      ? override.value
      : byKey.get(key) ?? systemConfigDefaults[key]

  return {
    daily: get('referralDailyQualifiedLimit'),
    lifetime: get('referralLifetimeQualifiedLimit'),
  }
}

function assertReferralQuotaConfigValid(effective: EffectiveReferralQuotaConfig) {
  // daily = 0 is an intentional operational pause and is therefore exempt
  // from the normal daily <= lifetime relationship.
  if (effective.daily !== 0 && effective.daily > effective.lifetime) {
    throw badRequest('邀请码每日合格人数上限不得超过生命周期上限（每日上限为 0 时表示暂停）')
  }
}

function formatSystemConfig(key: SystemConfigKey, row?: SystemConfigRow | null) {
  return {
    key,
    value: row?.value ?? systemConfigDefaults[key],
    defaultValue: systemConfigDefaults[key],
    description: systemConfigDescriptions[key],
    group: systemConfigGroups[key],
    unit: systemConfigUnits[key] ?? null,
    hint: systemConfigHints[key] ?? null,
    min: systemConfigBounds[key].min,
    max: systemConfigBounds[key].max,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  }
}

/** Read just the requested keys, preserving the single-key default semantics. */
export async function getSystemConfigValues<K extends SystemConfigKey>(
  keys: readonly K[],
  tx?: Pick<Prisma.TransactionClient, 'systemConfig'>,
): Promise<Record<K, number>> {
  const uniqueKeys = [...new Set(keys)]
  const client = tx ?? prisma
  const rows = uniqueKeys.length ? await client.systemConfig.findMany({
    where: { key: { in: uniqueKeys } },
    select: { key: true, value: true },
  }) : []
  const byKey = new Map(rows.map(row => [row.key, row.value]))
  return Object.fromEntries(uniqueKeys.map(key => [key, byKey.get(key) ?? systemConfigDefaults[key]])) as Record<K, number>
}

export async function getSystemConfigValue(
  key: SystemConfigKey,
  tx?: Prisma.TransactionClient
) {
  const client: ConfigClient = tx ?? prisma
  const row = await client.systemConfig.findUnique({
    where: { key },
    select: { value: true },
  })

  return row?.value ?? systemConfigDefaults[key]
}

export async function getRefreshTokenMaxAgeMs(): Promise<number> {
  const days = await getSystemConfigValue('refreshTokenMaxAgeDays')
  if (typeof days === 'number' && days > 0) {
    return days * oneDayMs
  }
  return config.refreshTokenMaxAgeMs
}

export async function listSystemConfigs() {
  const rows = await prisma.systemConfig.findMany({
    where: { key: { in: [...systemConfigKeys] } },
    select: { key: true, value: true, updatedAt: true, updatedBy: true },
  })
  const byKey = new Map(rows.map(row => [row.key, row]))

  return systemConfigKeys.map(key => formatSystemConfig(key, byKey.get(key)))
}

export const PROTECTED_CS_ROLLOUT_CONFIG_KEYS = [
  'csPreSalesMode',
  'csTrialMode',
  'csPaidPurchaseMode',
] as const

export type ProtectedCsRolloutConfigKey = typeof PROTECTED_CS_ROLLOUT_CONFIG_KEYS[number]
export type CustomerServiceRolloutMode = 'off' | 'pilot' | 'all'

export function isProtectedCsRolloutConfigKey(key: string): key is ProtectedCsRolloutConfigKey {
  return (PROTECTED_CS_ROLLOUT_CONFIG_KEYS as readonly string[]).includes(key)
}

/** Fail-closed conversion from SystemConfig integer (0/1/2) to domain rollout mode. */
export function toCustomerServiceRolloutMode(raw: number | null | undefined): CustomerServiceRolloutMode {
  if (raw === 1) return 'pilot'
  if (raw === 2) return 'all'
  return 'off'
}

export function fromCustomerServiceRolloutMode(mode: CustomerServiceRolloutMode): 0 | 1 | 2 {
  if (mode === 'pilot') return 1
  if (mode === 'all') return 2
  return 0
}

export function isRolloutModeCoveringMerchant(
  mode: CustomerServiceRolloutMode,
  isPilotMerchant: boolean,
): boolean {
  return mode === 'all' || (mode === 'pilot' && isPilotMerchant)
}

export async function getCsRolloutMode(
  key: ProtectedCsRolloutConfigKey,
  tx?: Prisma.TransactionClient,
): Promise<CustomerServiceRolloutMode> {
  return toCustomerServiceRolloutMode(await getSystemConfigValue(key, tx))
}

export async function updateSystemConfig(
  adminUserId: number,
  key: string,
  value: number
) {
  assertSystemConfigKey(key)
  if (isProtectedCsRolloutConfigKey(key)) {
    throw badRequest('该客服开放模式开关受保护，禁止通过通用系统配置接口修改，请使用客服发布控制专用接口')
  }
  assertSystemConfigValue(key, value)

  return prisma.$transaction(async tx => {
    if (isTierKey(key)) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYSTEM_CONFIG_CROSS_KEY_LOCK_CLASS}::int4, 3::int4)`
      const effective = await loadEffectiveTierConfig(tx, { key, value })
      assertTierConfigValid(effective)
    }
    if (isReferralQuotaKey(key)) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYSTEM_CONFIG_CROSS_KEY_LOCK_CLASS}::int4, 4::int4)`
      const effective = await loadEffectiveReferralQuotaConfig(tx, { key, value })
      assertReferralQuotaConfigValid(effective)
    }
    if (isCsDebounceGroupKey(key)) {
      // P1-01: serialize cross-key writes so concurrent admin updates cannot produce maxWait < debounceSec.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYSTEM_CONFIG_CROSS_KEY_LOCK_CLASS}::int4, 1::int4)`
      const current = await getSystemConfigValues(CS_DEBOUNCE_GROUP_KEYS, tx)
      const debounceSec = key === 'csAiDebounceSec' ? value : current.csAiDebounceSec
      const maxDebounceWaitSec = key === 'csAiMaxDebounceWaitSec' ? value : current.csAiMaxDebounceWaitSec
      if (maxDebounceWaitSec < debounceSec) {
        throw badRequest('客服 AI 防饥饿等待上限（csAiMaxDebounceWaitSec）不得小于追问防抖秒数（csAiDebounceSec）')
      }
    }
    if (isCsBuyerDailyLimitGroupKey(key)) {
      // P1-01: serialize cross-key writes so concurrent admin updates cannot produce afterSales < preSales.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYSTEM_CONFIG_CROSS_KEY_LOCK_CLASS}::int4, 2::int4)`
      const current = await getSystemConfigValues(CS_BUYER_DAILY_LIMIT_GROUP_KEYS, tx)
      const preSales = key === 'csAiBuyerDailyLimitPreSales' ? value : current.csAiBuyerDailyLimitPreSales
      const afterSales = key === 'csAiBuyerDailyLimitAfterSales' ? value : current.csAiBuyerDailyLimitAfterSales
      if (afterSales < preSales) {
        throw badRequest('单买家售后 AI 日限额（csAiBuyerDailyLimitAfterSales）不得低于售前日限额（csAiBuyerDailyLimitPreSales）')
      }
    }

    if (key === 'csReadReceiptsEnabled') {
      // P1-01: serialize kill-switch toggles against in-flight merchant `/read` transactions (Slot 2 EX),
      // covering the default-on case where no SystemConfig row exists yet.
      await lockCsReadReceiptsConfigExclusive(tx)
    }

    const existing = await tx.systemConfig.findUnique({
      where: { key },
      select: { value: true },
    })

    const updated = await tx.systemConfig.upsert({
      where: { key },
      create: {
        key,
        value,
        description: systemConfigDescriptions[key],
        updatedBy: adminUserId,
      },
      update: {
        value,
        description: systemConfigDescriptions[key],
        updatedBy: adminUserId,
      },
      select: {
        value: true,
        updatedAt: true,
        updatedBy: true,
      },
    })

    await tx.adminLog.create({
      data: {
        adminUserId,
        action: '更新系统配置',
        targetType: 'systemConfig',
        detail: `${key}: ${existing?.value ?? systemConfigDefaults[key]} -> ${value}`,
      },
    })

    return formatSystemConfig(key, updated)
  })
}
