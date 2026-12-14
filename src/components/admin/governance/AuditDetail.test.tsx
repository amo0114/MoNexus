import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuditDetailInline } from './AuditDetail'
import { getAdminAuditDetail } from '../../../api/governance'
import { fx } from '../../../test/governanceFixtures'

vi.mock('../../../api/governance', () => ({ getAdminAuditDetail: vi.fn() }))

beforeEach(() => vi.resetAllMocks())

describe('AuditDetailInline operationState', () => {
  it('shows an attempt as only requested, even without safe details', async () => {
    vi.mocked(getAdminAuditDetail).mockResolvedValue(fx.auditAttempt())
    render(<AuditDetailInline id={11} />)
    const state = await screen.findByTestId('audit-operation-state')
    expect(state).toHaveTextContent('仅发起请求')
    expect(state).toHaveTextContent('不代表已执行完成')
    expect(screen.getByText('该记录没有可安全展示的明细。')).toBeInTheDocument()
  })

  it('never presents a committed decision as cash returned', async () => {
    vi.mocked(getAdminAuditDetail).mockResolvedValue(fx.auditSafe())
    render(<AuditDetailInline id={10} />)
    expect(await screen.findByTestId('audit-operation-state')).toHaveTextContent('不代表现金已退回')
    expect(screen.getByText('合成运营理由')).toBeInTheDocument()
  })

  it('labels unmarked records as unknown and does not infer their age', async () => {
    vi.mocked(getAdminAuditDetail).mockResolvedValue(fx.auditUnknown())
    render(<AuditDetailInline id={12} />)
    expect(await screen.findByTestId('audit-operation-state')).toHaveTextContent('结果未知')
    expect(screen.queryByText(/旧版/)).not.toBeInTheDocument()
  })

  it('renders safe metadata for network-viewed audit rows without exposing IP or UA', async () => {
    vi.mocked(getAdminAuditDetail).mockResolvedValue({
      ...fx.auditSafe(),
      id: 19,
      action: '查看用户会话完整网络信息',
      actionCode: 'user.session.network.viewed',
      detailSafe: {
        source: 'session',
        sessionId: '11111111-1111-4111-8111-111111111111',
        count: 2,
      },
    })
    render(<AuditDetailInline id={19} />)
    const box = await screen.findByTestId('audit-detail')
    expect(box).toHaveTextContent('登录会话')
    expect(box).toHaveTextContent('11111111-1111-4111-8111-111111111111')
    expect(box).toHaveTextContent('2')
  })
})
