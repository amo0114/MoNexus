import type { BindableHttpFulfillmentProvider } from '../../api/adminCatalogV2'

export function isHttpFulfillmentProviderId(id: string | null | undefined): boolean {
  return typeof id === 'string' && /^http_[a-z][a-z0-9_]{0,26}$/.test(id)
}

export function httpForwardableFields(purchaseForm: unknown, provider: BindableHttpFulfillmentProvider) {
  if (!Array.isArray(purchaseForm)) return []
  return purchaseForm.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return []
    const field = item as { key?: unknown; label?: unknown }
    return typeof field.key === 'string' && typeof field.label === 'string' && provider.allowedInputKeys.includes(field.key)
      ? [{ key: field.key, label: field.label }] : []
  })
}

export function isValidFulfillmentSku(value: string): boolean {
  const sku = value.trim()
  return sku.length <= 64 && /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/.test(sku)
}

export default function HttpForwardedFields({ provider, purchaseForm, value, onChange, disabled }: {
  provider: BindableHttpFulfillmentProvider
  purchaseForm: unknown
  value: string[]
  onChange: (keys: string[]) => void
  disabled?: boolean
}) {
  const fields = httpForwardableFields(purchaseForm, provider)
  const obsolete = value.filter(key => !fields.some(field => field.key === key))
  return <fieldset disabled={disabled} className="space-y-2 rounded-lg border border-[var(--color-border)] p-3">
    <legend className="px-1 text-sm font-semibold">外发购买表单字段</legend>
    {fields.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">当前购买表单没有供应商允许外发的字段。</p>}
    {fields.length > 0 && <p className="text-sm text-[var(--color-text-muted)]">最多选 6 个。留空时不发送购买表单答案。</p>}
    {fields.map(({ key, label }) => <label key={key} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={value.includes(key)} disabled={!value.includes(key) && value.length >= 6}
        onChange={event => onChange(event.target.checked ? [...value, key] : value.filter(item => item !== key))} />
      {label}
    </label>)}
    {obsolete.length > 0 && <div className="space-y-1 text-sm text-[var(--color-warning-text)]" role="status">
      <p>外发字段已不可用：{obsolete.join('、')}。</p>
      <button type="button" className="btn-secondary" onClick={() => onChange(value.filter(key => !obsolete.includes(key)))}>移除不可用字段</button>
    </div>}
  </fieldset>
}
