vi.mock('./AdminPaymentSettingsPanel', () => ({ default: () => null }))
vi.mock('./AdminFakaSettingsPanel', () => ({ default: () => null }))
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminConfigPanel from './AdminConfigPanel'
import * as adminConfigApi from '../../api/adminConfig'
import * as adminBuildInfoApi from '../../api/adminBuildInfo'
import { bpsToPercentString, percentStringToBps } from './adminConfigMeta'
import { signInAdminWithPermissions, signInGovernedAdmin } from '../../test/adminAccess'
import { fx } from '../../test/governanceFixtures'
import { useAppStore } from '../../stores/appStore'

// Panels render standalone here; in the app AdminPage mounts them only after access settles.
beforeEach(() => signInAdminWithPermissions())

// Mock adminConfig API
vi.mock('../../api/adminConfig', () => ({
  getAdminConfig: vi.fn(),
  updateAdminConfig: vi.fn(),
}))

vi.mock('../../api/adminBuildInfo', () => ({
  getAdminBuildInfo: vi.fn(),
}))
vi.mock('./AdminMailPanel', () => ({ default: () => null }))
vi.mock('./AdminShortlinkSettingsPanel', () => ({ default: () => null }))
vi.mock('./AdminAiSettingsPanel', () => ({
  default: () => <div data-testid="mock-admin-ai-settings-panel">AI Settings Panel</div>,
}))

const MOCK_CONFIGS: adminConfigApi.AdminSystemConfig[] = [
  // 注册与邀请
  {
    key: 'registrationEnabled',
    value: 1,
    defaultValue: 1,
    description: '允许新用户注册',
    group: '注册与邀请',
    unit: null,
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'registrationInviteOnly',
    value: 0,
    defaultValue: 0,
    description: '注册必须使用邀请码',
    group: '注册与邀请',
    unit: null,
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'emailVerificationRequiredForValue',
    value: 1,
    defaultValue: 1,
    description: '交易与积分操作前须验证邮箱',
    group: '注册与邀请',
    unit: null,
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'referralInviterMinAgeDays',
    value: 7,
    defaultValue: 7,
    description: '邀请人最小账户年龄',
    group: '注册与邀请',
    unit: '天',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'referralDailyQualifiedLimit',
    value: 10,
    defaultValue: 10,
    description: '邀请码每日合格人数上限',
    group: '注册与邀请',
    unit: '人',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'referralLifetimeQualifiedLimit',
    value: 100,
    defaultValue: 100,
    description: '邀请码生命周期合格人数上限',
    group: '注册与邀请',
    unit: '人',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'inviteMinTierRank',
    value: 0,
    defaultValue: 0,
    description: '普通用户发码会员等级门槛',
    group: '注册与邀请',
    unit: null,
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'inviteQuotaUserMonthly',
    value: 5,
    defaultValue: 5,
    description: '普通用户每月邀请名额',
    group: '注册与邀请',
    unit: '枚',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'inviteQuotaMerchantMonthly',
    value: 50,
    defaultValue: 50,
    description: '商家每月邀请名额',
    group: '注册与邀请',
    unit: '枚',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'inviteCodeTtlDays',
    value: 30,
    defaultValue: 30,
    description: '邀请码有效期',
    group: '注册与邀请',
    unit: '天',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },

  // 基础奖励
  {
    key: 'registerReward',
    value: 100,
    defaultValue: 100,
    description: '新用户注册奖励积分',
    group: '基础奖励',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'checkinReward',
    value: 10,
    defaultValue: 10,
    description: '每日签到奖励积分',
    group: '基础奖励',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'inviteReward',
    value: 50,
    defaultValue: 50,
    description: '邀请新用户奖励积分',
    group: '基础奖励',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'growthRewardHoldDays',
    value: 7,
    defaultValue: 7,
    description: '注册与邀请奖励冷静期',
    group: '基础奖励',
    unit: '天',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },

  // 会员等级
  {
    key: 'memberTierSilverThreshold',
    value: 1000,
    defaultValue: 1000,
    description: '银卡会员累计积分门槛',
    group: '会员等级',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'memberTierGoldThreshold',
    value: 5000,
    defaultValue: 5000,
    description: '金卡会员累计积分门槛',
    group: '会员等级',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'memberTierPlatinumThreshold',
    value: 20000,
    defaultValue: 20000,
    description: '铂金会员累计积分门槛',
    group: '会员等级',
    unit: '积分',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'memberTierSilverBonusBps',
    value: 500, // 5%
    defaultValue: 500,
    description: '银卡额外加成基点',
    group: '会员等级',
    unit: '%',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'memberTierGoldBonusBps',
    value: 1000, // 10%
    defaultValue: 1000,
    description: '金卡额外加成基点',
    group: '会员等级',
    unit: '%',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
  {
    key: 'memberTierPlatinumBonusBps',
    value: 2000, // 20%
    defaultValue: 2000,
    description: '铂金额外加成基点',
    group: '会员等级',
    unit: '%',
    hint: null,
    updatedAt: null,
    updatedBy: null,
  },
]

describe('AdminConfigPanel & B2 Specifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(adminConfigApi.getAdminConfig).mockResolvedValue(MOCK_CONFIGS)
    vi.mocked(adminBuildInfoApi.getAdminBuildInfo).mockResolvedValue({
      version: null,
      commit: null,
      builtAt: null,
      environment: 'test',
      releaseTag: null,
      source: 'unavailable',
    })
  })

  it('accurately converts between percentage strings and integer basis points', () => {
    expect(bpsToPercentString(500)).toBe('5')
    expect(bpsToPercentString(525)).toBe('5.25')
    expect(bpsToPercentString(0)).toBe('0')

    expect(percentStringToBps('5')).toEqual({ value: 500 })
    expect(percentStringToBps('5.25')).toEqual({ value: 525 })
    expect(percentStringToBps('0.01')).toEqual({ value: 1 })
    expect(percentStringToBps('100')).toEqual({ value: 10000 })
    expect(percentStringToBps('5.255').error).toBe('百分比最多支持两位小数')
    expect(percentStringToBps('101').error).toBe('百分比必须在 0% ~ 100% 之间')
    expect(percentStringToBps('-1').error).toBe('百分比最多支持两位小数')
  })

  it('keeps the notification switch at the confirmed value until a save succeeds', async () => {
    const notification: adminConfigApi.AdminSystemConfig = {
      key: 'notificationEnabled', value: 0, defaultValue: 0,
      description: '启用站内通知', group: '通知', unit: null, hint: null, updatedAt: null, updatedBy: null,
    }
    vi.mocked(adminConfigApi.getAdminConfig).mockResolvedValue([...MOCK_CONFIGS, notification])
    vi.mocked(adminConfigApi.updateAdminConfig).mockRejectedValueOnce({
      response: { data: { error: { message: 'notification save failed' } } },
    })
    render(<AdminConfigPanel />)
    fireEvent.click(await screen.findByRole('tab', { name: '高级运维' }))
    const toggle = screen.getByRole('switch', { name: '启用站内通知' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    await screen.findByText('notification save failed')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    const refresh = vi.spyOn(useAppStore.getState(), 'loadRegistry').mockResolvedValue()
    try {
      vi.mocked(adminConfigApi.updateAdminConfig).mockResolvedValueOnce({ ...notification, value: 1 })
      fireEvent.click(toggle)
      await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
      expect(adminConfigApi.updateAdminConfig).toHaveBeenLastCalledWith('notificationEnabled', 1)
      expect(refresh).toHaveBeenCalledOnce()
      expect(screen.queryByTestId('admin-config-save-notificationEnabled')).not.toBeInTheDocument()
    } finally { refresh.mockRestore() }
  })

  it('renders all group tabs and loads configs from single source', async () => {
    render(<AdminConfigPanel />)
    expect(screen.getByText('加载中...')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '注册与邀请' })).toBeInTheDocument()
    })

    const groupTitles = [
      '注册与邀请',
      '基础奖励',
      '会员等级',
      '交易与交付',
      '库存提醒',
      '商品运营',
      'AI 辅助',
      '高级运维',
      '系统信息',
    ]

    for (const title of groupTitles) {
      expect(screen.getByRole('tab', { name: title })).toBeInTheDocument()
    }
  })

  it('shows system info inside the config panel without filling a missing artifact', async () => {
    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '系统信息' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('tab', { name: '系统信息' }))
    expect(await screen.findByTestId('admin-system-info-panel')).toBeInTheDocument()
    expect(screen.getByTestId('admin-system-info-unavailable')).toHaveTextContent('构建信息未提供')
  })

  it('switches between group tabs while preserving draft inputs in memory', async () => {
    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '基础奖励' })).toBeInTheDocument()
    })

    // Switch to 基础奖励
    fireEvent.click(screen.getByRole('tab', { name: '基础奖励' }))

    const checkinInput = await screen.findByTestId('admin-config-input-checkinReward')
    expect(checkinInput).toHaveValue(10)

    // Edit input draft
    fireEvent.change(checkinInput, { target: { value: '25' } })
    expect(checkinInput).toHaveValue(25)

    // Switch away to 会员等级
    fireEvent.click(screen.getByRole('tab', { name: '会员等级' }))
    expect(await screen.findByText('青铜会员')).toBeInTheDocument()

    // Switch back to 基础奖励
    fireEvent.click(screen.getByRole('tab', { name: '基础奖励' }))
    const checkinInputAgain = screen.getByTestId('admin-config-input-checkinReward')
    expect(checkinInputAgain).toHaveValue(25) // draft preserved in memory!
  })

  it('enforces strictly increasing order on member tier thresholds', async () => {
    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '会员等级' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('tab', { name: '会员等级' }))
    await screen.findByText('青铜会员')

    // Current silver=1000, gold=5000, platinum=20000
    // Try setting silver threshold >= gold (5000)
    const silverInput = screen.getByTestId('admin-config-input-memberTierSilverThreshold')
    fireEvent.change(silverInput, { target: { value: '6000' } })

    const silverSave = screen.getByTestId('admin-config-save-memberTierSilverThreshold')
    fireEvent.click(silverSave)

    // updateAdminConfig must not be called
    expect(adminConfigApi.updateAdminConfig).not.toHaveBeenCalled()
    expect(screen.getByText(/银卡门槛必须小于金卡门槛/)).toBeInTheDocument()
  })

  it('saves percentage bonus by converting to bps', async () => {
    vi.mocked(adminConfigApi.updateAdminConfig).mockResolvedValue({
      key: 'memberTierSilverBonusBps',
      value: 750,
      defaultValue: 500,
      description: '银卡额外加成基点',
      group: '会员等级',
      unit: '%',
      hint: null,
      updatedAt: null,
      updatedBy: null,
    })

    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '会员等级' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('tab', { name: '会员等级' }))

    const silverBonusInput = await screen.findByTestId('admin-config-input-memberTierSilverBonusBps')
    expect(silverBonusInput).toHaveValue(5) // converted from 500 bps

    fireEvent.change(silverBonusInput, { target: { value: '7.5' } })
    const silverBonusSave = screen.getByTestId('admin-config-save-memberTierSilverBonusBps')
    fireEvent.click(silverBonusSave)

    await waitFor(() => {
      // Must have converted 7.5% -> 750 bps
      expect(adminConfigApi.updateAdminConfig).toHaveBeenCalledWith('memberTierSilverBonusBps', 750)
    })
  })

  it('handles save failures without fake success, retaining draft and displaying error', async () => {
    vi.mocked(adminConfigApi.updateAdminConfig).mockRejectedValue({
      response: { data: { error: '网络超时，保存失败' } },
    })

    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '基础奖励' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('tab', { name: '基础奖励' }))

    const checkinInput = await screen.findByTestId('admin-config-input-checkinReward')
    fireEvent.change(checkinInput, { target: { value: '30' } })

    const saveBtn = screen.getByTestId('admin-config-save-checkinReward')
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(screen.getByText('网络超时，保存失败')).toBeInTheDocument()
    })
    // Draft is retained
    expect(checkinInput).toHaveValue(30)
  })

  it('validates single-item saves against server values without being blocked by uncommitted drafts of other fields, preserving other drafts', async () => {
    vi.mocked(adminConfigApi.updateAdminConfig).mockImplementation(async (key, value) => {
      const existing = MOCK_CONFIGS.find((c) => c.key === key)
      return {
        key,
        value,
        defaultValue: existing?.defaultValue ?? value,
        description: existing?.description ?? '',
        group: existing?.group ?? '',
        unit: existing?.unit ?? null,
        hint: existing?.hint ?? null,
        updatedAt: null,
        updatedBy: null,
      }
    })

    render(<AdminConfigPanel />)
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '注册与邀请' })).toBeInTheDocument()
    })

    // Scenario 1: referral daily limit draft vs lifetime limit save
    // Server daily = 10, lifetime = 100
    const dailyInput = screen.getByTestId('admin-config-input-referralDailyQualifiedLimit')
    const lifetimeInput = screen.getByTestId('admin-config-input-referralLifetimeQualifiedLimit')
    const lifetimeSaveBtn = screen.getByTestId('admin-config-save-referralLifetimeQualifiedLimit')

    // Operator enters daily draft = 50 (uncommitted, > 20)
    fireEvent.change(dailyInput, { target: { value: '50' } })
    expect(dailyInput).toHaveValue(50)

    // Operator enters lifetime draft = 20 (which is < draft 50, but >= server confirmed daily 10)
    fireEvent.change(lifetimeInput, { target: { value: '20' } })
    expect(lifetimeInput).toHaveValue(20)

    // Save lifetime limit: must succeed against server daily=10, NOT blocked by daily draft=50
    fireEvent.click(lifetimeSaveBtn)

    await waitFor(() => {
      expect(adminConfigApi.updateAdminConfig).toHaveBeenCalledWith('referralLifetimeQualifiedLimit', 20)
    })

    // Verify daily input draft 50 is NOT wiped out after lifetime was saved!
    expect(dailyInput).toHaveValue(50)

    // Scenario 2: Member tier cross-draft isolation
    fireEvent.click(screen.getByRole('tab', { name: '会员等级' }))
    await screen.findByText('青铜会员')

    // Server silver=1000, gold=5000, platinum=20000
    const silverInput = screen.getByTestId('admin-config-input-memberTierSilverThreshold')
    const goldInput = screen.getByTestId('admin-config-input-memberTierGoldThreshold')
    const silverSaveBtn = screen.getByTestId('admin-config-save-memberTierSilverThreshold')

    // Operator edits gold draft to 800 (temporarily < silver 1000)
    fireEvent.change(goldInput, { target: { value: '800' } })
    expect(goldInput).toHaveValue(800)

    // Operator edits silver draft to 900 (< server gold 5000) and saves
    fireEvent.change(silverInput, { target: { value: '900' } })
    fireEvent.click(silverSaveBtn)

    await waitFor(() => {
      expect(adminConfigApi.updateAdminConfig).toHaveBeenCalledWith('memberTierSilverThreshold', 900)
    })

    // Verify gold input draft 800 is still preserved in memory!
    expect(goldInput).toHaveValue(800)
  })

  it('converts checkinDeductMaxBps between percentage and bps and enforces 50% cap', async () => {
    vi.mocked(adminConfigApi.getAdminConfig).mockResolvedValue([
      ...MOCK_CONFIGS,
      {
        key: 'checkinDeductMaxBps',
        value: 2000,
        defaultValue: 2000,
        description: '纽粒订单抵扣上限',
        group: '奖励发放',
        unit: '%',
        hint: null,
        min: 0,
        max: 5000,
        updatedAt: null,
        updatedBy: null,
      },
    ])
    vi.mocked(adminConfigApi.updateAdminConfig).mockResolvedValue({
      key: 'checkinDeductMaxBps',
      value: 3000,
      defaultValue: 2000,
      description: '纽粒订单抵扣上限',
      group: '奖励发放',
      unit: '%',
      hint: null,
      min: 0,
      max: 5000,
      updatedAt: null,
      updatedBy: null,
    })

    render(<AdminConfigPanel />)
    fireEvent.click(await screen.findByRole('tab', { name: '基础奖励' }))

    const input = await screen.findByTestId('admin-config-input-checkinDeductMaxBps')
    expect(input).toHaveValue(20)

    // Reject > 50%
    fireEvent.change(input, { target: { value: '60' } })
    fireEvent.click(screen.getByTestId('admin-config-save-checkinDeductMaxBps'))
    expect(await screen.findByText('百分比不能大于 50%')).toBeInTheDocument()
    expect(adminConfigApi.updateAdminConfig).not.toHaveBeenCalled()

    // Save 30% -> 3000 bps
    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.click(screen.getByTestId('admin-config-save-checkinDeductMaxBps'))
    await waitFor(() => {
      expect(adminConfigApi.updateAdminConfig).toHaveBeenCalledWith('checkinDeductMaxBps', 3000)
    })
  })

  it('exposes csReadReceiptsEnabled to settings.manage-only admins while keeping AI-exclusive panels and keys gated by ai.manage (P2-02)', async () => {
    const aiQuotaItem: adminConfigApi.AdminSystemConfig = {
      key: 'aiProductCopilotDailyQuotaAdmin',
      value: 0,
      defaultValue: 0,
      description: '管理员每日 AI 整理次数',
      group: 'AI 辅助',
      unit: '次/日',
      hint: null,
      min: 0,
      max: 1000,
      updatedAt: null,
      updatedBy: null,
    }
    const readReceiptItem: adminConfigApi.AdminSystemConfig = {
      key: 'csReadReceiptsEnabled',
      value: 1,
      defaultValue: 1,
      description: '客服消息店铺级已读回执开关（0=停用/1=启用）',
      group: 'AI 辅助',
      unit: '开关（0/1）',
      hint: null,
      min: 0,
      max: 1,
      updatedAt: null,
      updatedBy: null,
    }
    vi.mocked(adminConfigApi.getAdminConfig).mockResolvedValue([...MOCK_CONFIGS, aiQuotaItem, readReceiptItem])
    vi.mocked(adminConfigApi.updateAdminConfig).mockResolvedValueOnce({ ...readReceiptItem, value: 0 })

    // 1) settings.manage ONLY (without ai.manage): can access AI 辅助 tab solely for csReadReceiptsEnabled.
    signInGovernedAdmin({
      ...fx.capabilitiesOperator(),
      permissions: ['settings.manage'],
    })
    const view = render(<AdminConfigPanel />)
    const aiTab = await screen.findByRole('tab', { name: 'AI 辅助' })
    fireEvent.click(aiTab)

    const toggle = await screen.findByTestId('admin-config-switch-csReadReceiptsEnabled')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByTestId('mock-admin-ai-settings-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-config-input-aiProductCopilotDailyQuotaAdmin')).not.toBeInTheDocument()

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(adminConfigApi.updateAdminConfig).toHaveBeenCalledWith('csReadReceiptsEnabled', 0)
      expect(toggle).toHaveAttribute('aria-checked', 'false')
    })
    view.unmount()

    // 2) settings.manage + ai.manage: sees AdminAiSettingsPanel, AI-exclusive quota keys, AND csReadReceiptsEnabled.
    signInGovernedAdmin({
      ...fx.capabilitiesOperator(),
      permissions: ['settings.manage', 'ai.manage'],
    })
    render(<AdminConfigPanel />)
    fireEvent.click(await screen.findByRole('tab', { name: 'AI 辅助' }))
    expect(await screen.findByTestId('mock-admin-ai-settings-panel')).toBeInTheDocument()
    expect(screen.getByTestId('admin-config-input-aiProductCopilotDailyQuotaAdmin')).toBeInTheDocument()
    expect(screen.getByTestId('admin-config-switch-csReadReceiptsEnabled')).toBeInTheDocument()
  })
})
