import { useCallback, useEffect, useRef, useState } from 'react'
import { History, Shield, ShieldCheck } from 'lucide-react'
import { getMerchantTeamSettings, updateMerchantSharedRead } from '../../api/merchantSupport'
import { getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import type { MerchantCsPolicyAuditItem, MerchantCsTeamSettings } from '../../types/support'
import ConfirmDialog from '../ui/ConfirmDialog'
import { Skeleton } from '../ui/Skeleton'
import { formatTime } from '../support/supportLabels'
import {
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
} from '../support/chatStyles'

export interface MerchantCsSharedReadControlProps {
  open: boolean
  onPolicyChanged?: (enabled: boolean) => void
}

function formatAuditTitle(item: MerchantCsPolicyAuditItem): string {
  if (item.action === 'shared_read_toggled') {
    return item.nextMode === 'shared_read' ? '开启同店共享只读' : '关闭共享，切回严格模式'
  }
  if (item.action === 'owner_takeover_pre_sales') {
    return `店主强制接管售前会话${item.targetRef ? `（${item.targetRef}）` : ''}`
  }
  if (item.action === 'owner_takeover_after_sales') {
    return `店主强制接管售后会话${item.targetRef ? `（${item.targetRef}）` : ''}`
  }
  return item.action
}

export default function MerchantCsSharedReadControl({
  open,
  onPolicyChanged,
}: MerchantCsSharedReadControlProps) {
  const showToast = useAppStore((s) => s.showToast)
  const [settings, setSettings] = useState<MerchantCsTeamSettings | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmNext, setConfirmNext] = useState<boolean | null>(null)
  const reqRef = useRef(0)

  const load = useCallback(async () => {
    if (typeof getMerchantTeamSettings !== 'function') return
    const reqId = ++reqRef.current
    setLoading(true)
    setError(null)
    try {
      const next = await getMerchantTeamSettings()
      if (reqId !== reqRef.current) return
      setSettings(next)
      setError(null)
    } catch (err) {
      if (reqId !== reqRef.current) return
      setError(getApiErrorMessage(err, '协作设置加载失败'))
    } finally {
      if (reqId === reqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
    return () => { reqRef.current += 1 }
  }, [open, load])

  async function applyToggle(enabled: boolean) {
    if (busy) return
    setBusy(true)
    try {
      const next = await updateMerchantSharedRead({
        enabled,
        reasonCode: enabled ? 'owner_enable_collaboration' : 'owner_disable_strict_default',
      })
      setSettings(next)
      setConfirmNext(null)
      onPolicyChanged?.(next.sharedReadEnabled)
      showToast(
        next.sharedReadEnabled
          ? '已开启同店共享只读模式（仅共享查看，不共享回复/关闭）'
          : '已关闭共享并切回严格模式，非本人会话查看权限已立即撤销',
        'success',
      )
    } catch (err) {
      showToast(getApiErrorMessage(err, '修改同店共享设置失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 flex flex-col gap-3"
      data-testid="merchant-shared-read-control"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {settings?.sharedReadEnabled ? (
            <ShieldCheck className="w-4 h-4 text-[var(--color-chat-action)]" aria-hidden="true" />
          ) : (
            <Shield className={`w-4 h-4 ${CHAT_MUTED_TEXT_CLASS}`} aria-hidden="true" />
          )}
          <h3 className="font-semibold text-sm text-[var(--color-text)]">同店会话查看模式</h3>
        </div>
        {settings && (
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
              settings.sharedReadEnabled
                ? 'border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[var(--color-primary-tint)] text-[var(--color-chat-action)]'
                : `border-[var(--color-border)] bg-[var(--color-surface)] ${CHAT_MUTED_TEXT_CLASS}`
            }`}
            data-testid="merchant-shared-read-status"
          >
            {settings.sharedReadEnabled ? '同店共享只读' : '严格模式（默认）'}
          </span>
        )}
      </div>

      <p className={`text-xs leading-relaxed ${CHAT_MUTED_TEXT_CLASS}`}>
        默认「严格模式」下普通客服仅可查看本人接待或负责的会话全文。开启「同店共享只读」后，本店在职客服可查看同店其他客服的售前与售后会话全文，但仍不能未经转接替他人回复或关闭；旁观浏览不会触发买家侧「商家已读」；平台内部备注与交付卡密权限保持不变。平台对权限约束、隐私告知与变更审计负责，关闭后将立即撤销非本人全文权限。
      </p>

      {loading && !settings ? (
        <div className="space-y-2">
          <Skeleton className="h-8 w-36 rounded-lg" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : error && !settings ? (
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--color-danger-text)]">
          <span>{error}</span>
          <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs cursor-pointer`} onClick={() => void load()}>重试</button>
        </div>
      ) : settings ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
              {settings.updatedAt
                ? `最近变更：${formatTime(settings.updatedAt)}${settings.updatedBy?.nickname ? ` · ${settings.updatedBy.nickname}` : ''}`
                : '尚未变更过，当前为默认严格模式'}
            </span>
            {settings.sharedReadEnabled ? (
              <button
                type="button"
                className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`}
                disabled={busy}
                data-testid="merchant-shared-read-disable"
                onClick={() => setConfirmNext(false)}
              >
                关闭并切回严格模式
              </button>
            ) : (
              <button
                type="button"
                className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`}
                disabled={busy || !settings.canEnableSharedRead}
                data-testid="merchant-shared-read-enable"
                onClick={() => setConfirmNext(true)}
              >
                开启同店共享只读
              </button>
            )}
          </div>
          {!settings.sharedReadEnabled && !settings.canEnableSharedRead && (
            <p className="text-xs text-[var(--color-warning-text)]">
              仅正常营业中的店铺可开启同店共享只读模式。
            </p>
          )}

          {settings.recentAudits.length > 0 && (
            <div className="border-t border-[var(--color-border)] pt-2.5 space-y-1.5" data-testid="merchant-shared-read-audits">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--color-text)]">
                <History className={`w-3.5 h-3.5 ${CHAT_MUTED_TEXT_CLASS}`} aria-hidden="true" />
                最近权限与接管审计（不可篡改）
              </div>
              <ul className="space-y-1 max-h-40 overflow-y-auto pr-1">
                {settings.recentAudits.map((audit) => (
                  <li
                    key={audit.id}
                    className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-xs flex flex-col gap-0.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-[var(--color-text)]">{formatAuditTitle(audit)}</span>
                      <span className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS}`}>{formatTime(audit.createdAt)}</span>
                    </div>
                    <span className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS}`}>
                      操作人：{audit.actor?.nickname ?? '店主'}
                      {audit.previousClaimant ? ` · 原接待：${audit.previousClaimant.nickname ?? `#${audit.previousClaimant.id}`}` : ''}
                      {audit.nextClaimant ? ` → 新接待：${audit.nextClaimant.nickname ?? `#${audit.nextClaimant.id}`}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : null}

      <ConfirmDialog
        open={confirmNext !== null}
        onOpenChange={(isOpen) => { if (!isOpen && !busy) setConfirmNext(null) }}
        title={confirmNext ? '确认开启同店共享只读模式？' : '确认关闭共享并切回严格模式？'}
        description={
          confirmNext
            ? '开启后本店所有在职客服将可查看同店其他客服接待中及历史会话全文（仅只读，不能替他人回复或关闭，且旁观不触发买家「商家已读」）。此操作将写入不可变审计日志。'
            : '关闭后将立即撤销普通客服对非本人接待/非负责会话的全文查看权限，已打开的旁观窗口将在同步或下次操作时自动清退。此操作将写入不可变审计日志。'
        }
        confirmLabel={confirmNext ? '确认开启' : '确认关闭'}
        tone={confirmNext ? 'primary' : 'danger'}
        onConfirm={async () => {
          if (confirmNext === null) return
          await applyToggle(confirmNext)
        }}
      />
    </section>
  )
}
