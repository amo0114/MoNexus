import api from './client'
import { invalidateRegistryCache } from './registry'

export type AdminSystemConfigKey =
  | 'notificationEnabled'
  | 'notificationExpiryDays'
  // 注册与邀请 (10)
  | 'registrationEnabled'
  | 'registrationInviteOnly'
  | 'emailVerificationRequiredForValue'
  | 'referralInviterMinAgeDays'
  | 'referralDailyQualifiedLimit'
  | 'referralLifetimeQualifiedLimit'
  | 'inviteMinTierRank'
  | 'inviteQuotaUserMonthly'
  | 'inviteQuotaMerchantMonthly'
  | 'inviteCodeTtlDays'
  // 基础奖励 (12)
  | 'registerReward'
  | 'checkinReward'
  | 'inviteReward'
  | 'growthRewardHoldDays'
  | 'checkinStreakReward3'
  | 'checkinStreakReward7'
  | 'checkinStreakReward14'
  | 'checkinStreakReward30'
  | 'checkinMonthlyReward'
  | 'checkinMakeupPrice'
  | 'checkinMakeupMonthlyLimit'
  | 'checkinRewardClaimDays'
  | 'checkinDeductMaxBps'
  | 'checkinPointsTtlDays'
  // 会员等级 (6)
  | 'memberTierSilverThreshold'
  | 'memberTierGoldThreshold'
  | 'memberTierPlatinumThreshold'
  | 'memberTierSilverBonusBps'
  | 'memberTierGoldBonusBps'
  | 'memberTierPlatinumBonusBps'
  // 交易与交付 (9)
  | 'checkoutVerifyAmountThreshold'
  | 'checkoutVerifyDailyThreshold'
  | 'fileUrlTtlSeconds'
  | 'fileAccessWindowDays'
  | 'deliveryFileMaxMb'
  | 'autoCloseDays'
  | 'fulfillmentSlaDays'
  | 'acceptTimeoutHours'
  | 'subscriptionRemindDays'
  | 'autoProvisionMaxAttempts'
  // 库存提醒 (2)
  | 'lowStockThreshold'
  | 'lowStockNotifyCooldownHours'
  // 商品运营 (8)
  | 'hotWindowDays'
  | 'hotMinSales'
  | 'hotTopPercent'
  | 'hotRecomputeMinutes'
  | 'hotRunTimeoutMinutes'
  | 'partnerSpendWindowDays'
  | 'partnerMinPromotionPoints'
  | 'partnerEntitlementDays'
  // AI 辅助 & 客服 AI 参数（严格排除 csPreSalesMode / csTrialMode / csPaidPurchaseMode 三项受保护开关）
  | 'aiProductCopilotDailyQuotaAdmin'
  | 'aiProductCopilotDailyQuotaMerchant'
  | 'aiMerchantAgentDailyQuotaMerchant'
  | 'csAiDraftDailyQuotaMerchant'
  | 'csAiDraftDailyQuotaPlatform'
  | 'csAiPreviewDailyQuotaMerchant'
  | 'csAiPreviewDailyQuotaPlatform'
  | 'csAiUpstreamDailyBudgetMerchant'
  | 'csAiUpstreamDailyBudgetPlatform'
  | 'csAiDebounceSec'
  | 'csAiMaxDebounceWaitSec'
  | 'csReceptionIdleTimeoutMin'
  | 'csPreSalesMaxOpenPerBuyer'
  | 'csPreSalesBuyerRateLimitPerMin'
  | 'csAiBuyerDailyLimitPreSales'
  | 'csAiBuyerDailyLimitAfterSales'
  | 'csAfterSalesBuyerRateLimitPerMin'
  | 'csAiSuppressionConsecutiveLimit'
  | 'csAiSuppressionNoticeCooldownSec'
  | 'csAiQuotaLowWatermarkPercent'
  | 'csAiMerchantBurnWindowMin'
  | 'csAiMerchantBurnMinCount'
  | 'csAiMerchantBurnPercentOfEntitlement'
  | 'csAiMerchantBurnCooldownMin'
  | 'aiChatSendStoreFalse'
  | 'csReadReceiptsEnabled'
  // 高级运维 (3)
  | 'refreshTokenMaxAgeDays'
  | 'defaultPageSize'
  | 'maxPageSize'

export interface AdminSystemConfig {
  key: AdminSystemConfigKey
  value: number
  defaultValue: number
  /** 中文配置项说明，配置页主标签 */
  description: string
  /** 中文分组名：奖励发放 / 安全 / 分页限制 / 库存 / 会员等级 */
  group: string
  /** 可选单位标注，如 积分 / 天 / 条/页 */
  unit: string | null
  /** 可选填写提示，如万分比换算说明 */
  hint: string | null
  /** 服务端权威取值区间（写入侧同表校验）；旧后端可能缺省。 */
  min?: number
  max?: number
  updatedAt: string | null
  updatedBy: number | null
}

export async function getAdminConfig(): Promise<AdminSystemConfig[]> {
  const { data } = await api.get<AdminSystemConfig[]>('/admin/config')
  return data
}

export async function updateAdminConfig(
  key: AdminSystemConfigKey,
  value: number,
): Promise<AdminSystemConfig> {
  const { data } = await api.put<AdminSystemConfig>(`/admin/config/${key}`, { value })
  invalidateRegistryCache()
  return data
}
