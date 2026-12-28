import { useState } from 'react'
import { PauseCircle, PlayCircle, Power, Shield, ShieldCheck } from 'lucide-react'
import { updateDutyStatus } from '../../api/merchantSupport'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import type { CsDutyStatus, DutyStatusUpdateResult, MerchantMemberSelf } from '../../types/support'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'
import { CHAT_MUTED_TEXT_CLASS, CHAT_PRIMARY_ACTION_BUTTON_CLASS, CHAT_SECONDARY_ACTION_BUTTON_CLASS } from '../support/chatStyles'
import { CS_DUTY_STATUS_LABELS, CS_DUTY_STATUS_TONES } from './merchantCsAccess'

export interface MerchantCsDutyBarProps {
  self: MerchantMemberSelf
  onDutyUpdated: (result?: DutyStatusUpdateResult) => void
  onAccessDenied: (message: string) => void
}

export default function MerchantCsDutyBar({
  self,
  onDutyUpdated,
  onAccessDenied,
}: MerchantCsDutyBarProps) {
  const showToast = useAppStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)
  const [offlineModalOpen, setOfflineModalOpen] = useState(false)
  const [releaseClaims, setReleaseClaims] = useState(true)

  const dutyStatus: CsDutyStatus = self.dutyStatus ?? 'offline'
  const sharedReadEnabled = Boolean(self.sharedReadEnabled)

  async function submitDutyChange(nextStatus: CsDutyStatus, releaseActiveClaims = false) {
    if (busy) return
    setBusy(true)
    try {
      const result = await updateDutyStatus({
        dutyStatus: nextStatus,
        releaseActiveClaims,
        ...(releaseActiveClaims || self.dutyStatusVersion !== undefined
          ? { expectedVersion: self.dutyStatusVersion ?? 0 }
          : {}),
        ...(self.dutyTenureKey ? { expectedTenureKey: self.dutyTenureKey } : {}),
      })
      setOfflineModalOpen(false)
      onDutyUpdated(result)
      const releasedTotal = result.releasedPreSalesCount + result.releasedAfterSalesCount
      if (releaseActiveClaims && releasedTotal > 0) {
        showToast(
          `已退出接待，并释放 ${result.releasedPreSalesCount} 条售前与 ${result.releasedAfterSalesCount} 条售后会话`,
          'success',
        )
      } else if (nextStatus === 'active') {
        showToast('已开始接待，可认领新的待人工会话', 'success')
      } else if (nextStatus === 'paused') {
        showToast('已切换为暂离挂起，既有会话仍可继续处理', 'info')
      } else {
        showToast('已切换为未开始接待', 'info')
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)
      if (status === 403 || code === 'FORBIDDEN') {
        setOfflineModalOpen(false)
        onAccessDenied(getApiErrorMessage(err, '无法进入店铺工作台'))
        return
      }
      if (code === 'STATE_CONFLICT') {
        setOfflineModalOpen(false)
        showToast('值班状态或任职状态已变更，已为你刷新最新状态', 'warning')
        onDutyUpdated()
        return
      }
      showToast(getApiErrorMessage(err, '更新接待状态失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div
        className="min-w-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-1.5 text-xs"
        data-testid="merchant-cs-duty-bar"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={CHAT_MUTED_TEXT_CLASS}>我的接待状态：</span>
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 font-semibold ${CS_DUTY_STATUS_TONES[dutyStatus]}`}
            data-testid="merchant-cs-duty-badge"
          >
            {CS_DUTY_STATUS_LABELS[dutyStatus]}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
              sharedReadEnabled
                ? 'border-[color-mix(in_srgb,var(--color-primary)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] text-[var(--color-chat-action)]'
                : `border-[var(--color-border)] bg-[var(--color-background)] ${CHAT_MUTED_TEXT_CLASS}`
            }`}
            data-testid="merchant-cs-policy-mode-badge"
          >
            {sharedReadEnabled ? (
              <>
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                同店共享只读
              </>
            ) : (
              <>
                <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                严格模式
              </>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={`${dutyStatus === 'active' ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
            disabled={busy || !self.canWrite || dutyStatus === 'active'}
            data-testid="merchant-duty-start"
            onClick={() => void submitDutyChange('active', false)}
          >
            <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
            开始接待
          </button>
          <button
            type="button"
            className={`${dutyStatus === 'paused' ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
            disabled={busy || dutyStatus === 'paused'}
            data-testid="merchant-duty-pause"
            onClick={() => void submitDutyChange('paused', false)}
          >
            <PauseCircle className="w-3.5 h-3.5" aria-hidden="true" />
            挂起
          </button>
          <button
            type="button"
            className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
            disabled={busy || (!self.canWrite && dutyStatus === 'offline')}
            data-testid="merchant-duty-offline"
            onClick={() => {
              setReleaseClaims(self.canWrite)
              setOfflineModalOpen(true)
            }}
          >
            <Power className="w-3.5 h-3.5" aria-hidden="true" />
            退出接待
          </button>
        </div>
      </div>

      <Dialog open={offlineModalOpen} onOpenChange={(open) => { if (!busy) setOfflineModalOpen(open) }}>
        <DialogContent className="max-w-md" data-testid="merchant-duty-offline-dialog">
          <DialogTitle>退出当前接待？</DialogTitle>
          <DialogDescription>
            退出后将切换为「未开始接待」，不再允许认领新会话；已在处理的会话若未释放仍可继续跟进。
          </DialogDescription>
          <div className="mt-4 space-y-4">
            {self.canWrite && (
              <label className="flex items-start gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={releaseClaims}
                  onChange={(e) => setReleaseClaims(e.target.checked)}
                  data-testid="merchant-duty-release-claims-checkbox"
                />
                <span>
                  <span className="font-medium text-[var(--color-text)] block">同时释放我当前接待中的全部会话</span>
                  <span className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                    释放后售前与售后会话将回到待人工队列，严格模式下你将不再查看已释放会话全文。
                  </span>
                </span>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`}
                disabled={busy}
                onClick={() => setOfflineModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`}
                disabled={busy}
                data-testid="merchant-duty-offline-confirm"
                onClick={() => void submitDutyChange('offline', self.canWrite && releaseClaims)}
              >
                {busy ? '提交中…' : '确认退出'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
