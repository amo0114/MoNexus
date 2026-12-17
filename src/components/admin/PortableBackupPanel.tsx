import { FormEvent, useEffect, useState } from 'react'
import { AlertTriangle, Download, FileArchive, LoaderCircle, Upload } from 'lucide-react'
import { getApiErrorMessage } from '../../api/error'
import {
  createPortableBackup,
  downloadPortableBackup,
  getPortableBackup,
  restorePortableBackup,
  type PortableBackupJob,
} from '../../api/portableBackups'
import { useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionContext, matchesAuthSessionContext } from '../../auth/sessionContext'
import ConfirmDialog from '../ui/ConfirmDialog'
import { useTabActions } from '../../auth/adminAccess'

function formatBytes(bytes?: number) {
  if (bytes === undefined) return '-'
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
export default function PortableBackupPanel() {
  const can = useTabActions('backup')
  const canStatus = can('status')
  const canExport = can('export')
  const canRestore = can('restore')
  const showToast = useAppStore((state) => state.showToast)
  const logout = useAuthStore((state) => state.logout)
  const [exportPassphrase, setExportPassphrase] = useState('')
  const [job, setJob] = useState<PortableBackupJob | null>(null)
  const [jobLookup, setJobLookup] = useState('')
  const [creating, setCreating] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [importing, setImporting] = useState(false)
  const [confirmingRestore, setConfirmingRestore] = useState(false)

  useEffect(() => {
    if (!canStatus || !job || job.state !== 'running') return
    const timer = window.setInterval(() => {
      getPortableBackup(job.id)
        .then(setJob)
        .catch((err) => {
          window.clearInterval(timer)
          showToast(getApiErrorMessage(err, '无法获取备份进度'), 'error')
        })
    }, 2_000)
    return () => window.clearInterval(timer)
  }, [canStatus, job?.id, job?.state, showToast])

  useEffect(() => {
    if (!canStatus) setJobLookup('')
    if (!canExport) setExportPassphrase('')
    if (!canRestore) { setConfirmingRestore(false); setImportFile(null); setImportPassphrase('') }
  }, [canStatus, canExport, canRestore])

  async function findExistingJob(event: FormEvent) {
    event.preventDefault()
    if (!canStatus) return
    try { setJob(await getPortableBackup(jobLookup.trim())) }
    catch (err) { showToast(getApiErrorMessage(err, '无法获取备份进度'), 'error') }
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (!canExport) return
    if (exportPassphrase.length < 12) {
      showToast('备份口令至少 12 个字符', 'error')
      return
    }
    setCreating(true)
    try {
      setJob(await createPortableBackup(exportPassphrase))
      setExportPassphrase('')
      showToast('正在创建加密备份包，请保持此页面打开')
    } catch (err) {
      showToast(getApiErrorMessage(err, '创建备份失败'), 'error')
    } finally {
      setCreating(false)
    }
  }

  async function handleDownload() {
    if (!canExport || !job || job.state !== 'ready') return
    setDownloading(true)
    try {
      await downloadPortableBackup(job)
      showToast('备份包已开始下载；请妥善保存口令和文件')
    } catch (err) {
      showToast(getApiErrorMessage(err, '下载备份失败'), 'error')
    } finally {
      setDownloading(false)
    }
  }

  function handleRestore(event: FormEvent) {
    event.preventDefault()
    if (!canRestore) return
    if (!importFile) {
      showToast('请选择 .monexus-backup 文件', 'error')
      return
    }
    if (importPassphrase.length < 12) {
      showToast('备份口令至少 12 个字符', 'error')
      return
    }
    setConfirmingRestore(true)
  }

  async function doRestore() {
    if (!canRestore || !importFile) return
    const restoreAuthContext = getAuthSessionContext(useAuthStore.getState())
    if (!restoreAuthContext) return
    setImporting(true)
    try {
      const result = await restorePortableBackup(importFile, importPassphrase)
      if (!matchesAuthSessionContext(restoreAuthContext, getAuthSessionContext(useAuthStore.getState()))) return
      showToast(`已恢复 ${result.objectCount} 个对象，即将退出并请重新登录`)
      logout(restoreAuthContext)
    } catch (err) {
      if (matchesAuthSessionContext(restoreAuthContext, getAuthSessionContext(useAuthStore.getState()))) {
        showToast(getApiErrorMessage(err, '导入失败'), 'error')
      }
    } finally {
      setImporting(false)
      setImportPassphrase('')
      setConfirmingRestore(false)
    }
  }

  const taskDescription = !job
    ? '尚未创建备份'
    : job.state === 'running'
      ? '正在创建加密备份包（导出数据库与上传文件）…'
      : job.state === 'ready'
        ? `备份已完成：${formatBytes(job.byteSize)}，包含 ${job.objectCount ?? 0} 个对象`
        : job.error ?? '备份创建失败'

  return (
    <div className="space-y-8" data-testid="portable-backup-panel">
      {canStatus && <form onSubmit={findExistingJob} className="flex flex-wrap items-end gap-2">
        <label className="text-sm">查询本人已有备份任务
          <input className="input ml-2" value={jobLookup} onChange={event => setJobLookup(event.target.value)}
            maxLength={36} pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" required />
        </label>
        <button type="submit" className="btn-secondary px-3 py-2">查询备份任务</button>
      </form>}

      {(canStatus || canExport) && <section className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-5 space-y-4">
        <div className="flex gap-3 items-start">
          <FileArchive className="w-5 h-5 text-[var(--color-primary)] mt-0.5 shrink-0" />
          <div>
            <h3 className="font-bold text-[var(--color-text)]">{canExport ? '创建可移植备份' : '备份任务状态'}</h3>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">
              备份范围：数据库与上传文件的加密备份包。说明：不含部署环境变量、JWT 密钥、数据库连接密钥及对象存储密钥，需要另外保存部署环境配置。
            </p>
          </div>
        </div>

        {canExport && <form onSubmit={handleCreate} className="flex flex-col sm:flex-row gap-3 sm:items-end">
          <label className="block flex-grow">
            <span className="text-sm font-medium text-[var(--color-text)]">
              备份加密口令（至少 12 字符，用于解密此备份包，请妥善保管）
            </span>
            <input
              type="password"
              autoComplete="new-password"
              value={exportPassphrase}
              onChange={(event) => setExportPassphrase(event.target.value)}
              disabled={creating || job?.state === 'running'}
              className="input mt-1 w-full"
            />
          </label>
          <button
            type="submit"
            disabled={creating || job?.state === 'running'}
            className="btn-cta px-4 py-2.5 disabled:opacity-50"
          >
            {creating || job?.state === 'running' ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <FileArchive className="w-4 h-4" />}
            {creating || job?.state === 'running' ? '创建中' : '创建备份'}
          </button>
        </form>}

        <div className={`text-sm rounded-md px-3 py-2 ${job?.state === 'failed' ? 'bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)]' : 'bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] text-[var(--color-text-muted)]'}`}>
          {taskDescription}
        </div>
        {job && (
          <details className="text-xs text-[var(--color-text-muted)]">
            <summary className="cursor-pointer hover:text-[var(--color-text)]">备份任务详情（排障）</summary>
            <div className="mt-1 font-mono text-[11px] pl-2 border-l border-[var(--color-border)] space-y-0.5">
              <div>任务编号：{job.id}</div>
              <div>任务状态：{job.state}</div>
              {job.fileName && <div>文件名：{job.fileName}</div>}
              {job.error && <div className="text-[var(--color-danger)]">失败原因：{job.error}</div>}
            </div>
          </details>
        )}
        {canExport && job?.state === 'ready' && (
          <button onClick={handleDownload} disabled={downloading} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
            {downloading ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            下载 {job.fileName}
          </button>
        )}
      </section>}

      {canRestore && <section className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-5 space-y-4">
        <div className="flex gap-3 items-start">
          <AlertTriangle className="w-5 h-5 text-[var(--color-danger)] mt-0.5 shrink-0" />
          <div>
            <h3 className="font-bold text-[var(--color-text)]">导入到新实例</h3>
            <p className="text-sm text-[var(--color-text-muted)] mt-1">
              仅适用于全新、无业务数据的空实例。系统会保留当前登录的引导管理员，并撤销所有旧会话。导入不可逆，不可在已有业务数据的实例上覆盖执行。
            </p>
          </div>
        </div>

        <form onSubmit={handleRestore} className="space-y-3">
          <label className="block">
            <span className="text-sm font-medium text-[var(--color-text)]">备份文件</span>
            <input
              type="file"
              accept=".monexus-backup,application/octet-stream"
              onChange={(event) => setImportFile(event.target.files?.[0] ?? null)}
              disabled={importing}
              className="block mt-1 text-sm text-[var(--color-text-muted)]"
            />
          </label>
          <label className="block max-w-xl">
            <span className="text-sm font-medium text-[var(--color-text)]">备份口令</span>
            <input
              type="password"
              autoComplete="current-password"
              value={importPassphrase}
              onChange={(event) => setImportPassphrase(event.target.value)}
              disabled={importing}
              className="input mt-1 w-full"
            />
          </label>
          <button type="submit" disabled={importing} className="btn-secondary px-4 py-2 text-sm border-[var(--color-danger)] text-[var(--color-danger)] disabled:opacity-50">
            {importing ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {importing ? '正在校验并导入' : '导入备份'}
          </button>
        </form>
      </section>}

      {/* Restore confirm — replaces window.confirm */}
      <ConfirmDialog
        open={canRestore && confirmingRestore}
        onOpenChange={setConfirmingRestore}
        title="导入备份"
        description="导入会替换当前空实例的业务数据并使当前会话失效，确定继续吗？"
        confirmLabel="继续导入"
        tone="danger"
        loading={importing}
        onConfirm={doRestore}
      />
    </div>
  )
}
