import { useEffect, useState } from 'react'
import {
  getVmqfoxMaintenance, setVmqfoxMaintenance, type VmqfoxMaintenanceSettings,
} from '../../api/adminIntegrations'
import { BUSINESS_TIME_ZONE, formatDateTime } from '../../utils/datetime'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'

const shanghaiMinute = new Intl.DateTimeFormat('sv-SE', {
  timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export default function VmqfoxMaintenancePanel({ providerVersion }: { providerVersion?: number }) {
  const [settings, setSettings] = useState<VmqfoxMaintenanceSettings | null>(null)
  const [endInput, setEndInput] = useState('')
  const [loadError, setLoadError] = useState('')
  const [operationError, setOperationError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)

  function accept(state: VmqfoxMaintenanceSettings) {
    setSettings(state)
    setEndInput(state.active && state.endsAt ? shanghaiMinute.format(new Date(state.endsAt)).replace(' ', 'T') : '')
  }

  useEffect(() => {
    let current = true
    setBusy(true)
    getVmqfoxMaintenance().then(state => {
      if (current) {
        accept(state)
        setLoadError('')
      }
    }).catch(err => {
      if (current) {
        setSettings(null)
        setLoadError(getApiErrorMessage(err, '无法加载小额通道维护状态'))
      }
    }).finally(() => {
      if (current) setBusy(false)
    })
    return () => { current = false }
  }, [providerVersion, refresh])

  async function toggle() {
    if (!settings || busy) return
    setBusy(true)
    setOperationError('')
    const enabled = !settings.active
    const endTime = endInput.replace(/(T\d{2}:\d{2})$/, '$1:00').replace(/\.000$/, '')
    try {
      accept(await setVmqfoxMaintenance({
        enabled,
        endsAt: enabled && endInput ? `${endTime}+08:00` : null,
        expectedVersion: settings.version,
      }))
    } catch (err) {
      setOperationError(getApiErrorMessage(err, '无法更新小额通道维护'))
      if (getApiErrorCode(err) === 'CONFLICT') setRefresh(value => value + 1)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="小额通道维护" className="space-y-3 rounded-lg border border-[var(--color-border)] p-4">
      <h4 className="font-semibold">小额通道维护</h4>
      {loadError && <p role="alert" className="text-sm text-[var(--color-danger)]">{loadError}</p>}
      {operationError && <p role="alert" className="text-sm text-[var(--color-danger)]">{operationError}</p>}
      {settings ? <>
        {settings.providerDisabled && <p role="status" className="text-sm">当前已停收，买家端不展示维护提示</p>}
        <p className="text-sm text-[var(--color-text-muted)]">
          {settings.active && settings.endsAt
            ? `维护中，预计 ${formatDateTime(settings.endsAt, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/\//g, '-')}（上海时间）结束`
            : settings.active ? '维护中，等待手动结束' : '维护未生效'}
        </p>
        {!settings.active && (
          <label className="block text-sm">
            结束时间（上海时间，可选）
            <input type="datetime-local" step={1} className="input mt-1 block" disabled={busy} value={endInput}
              onChange={event => setEndInput(event.target.value)} />
          </label>
        )}
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void toggle()}>
          {settings.active ? '结束小额通道维护' : '开启小额通道维护'}
        </button>
      </> : (
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
          setOperationError('')
          setRefresh(value => value + 1)
        }}>
          {busy ? '读取维护状态…' : '重新读取维护状态'}
        </button>
      )}
    </section>
  )
}
