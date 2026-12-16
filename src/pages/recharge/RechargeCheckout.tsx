import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Coins, Loader2, Wallet } from 'lucide-react'
import { formatCapBpsPercent } from '../../lib/pointBuckets'
import NexuDotIcon from '../../components/ui/NexuDotIcon'
import {
  createRechargeOrder,
  createRechargeQuote,
  getRechargeConfig,
  getRechargeOrder,
  type RechargeAmountSource,
  type RechargeConfig,
  type RechargeQuote,
} from '../../api/recharge'
import { getApiErrorCode, getApiErrorMessage, getApiFieldErrorMessage } from '../../api/error'
import { useAuthStore } from '../../stores/authStore'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useAppStore } from '../../stores/appStore'
import EmptyState from '../../components/ui/EmptyState'
import ErrorState from '../../components/ui/ErrorState'
import { Skeleton } from '../../components/ui/Skeleton'
import {
  currencyScale,
  formatCurrencyAmount,
  formatPoints,
  formatMinorUnits,
  parseMajorInput,
  RECHARGE_CURRENCIES,
  validateAmountBounds,
} from '../../domain/recharge/money'
import {
  canPayAmount, minimumRechargeAmount, paymentBrands, paymentPathKey, paymentPaths,
  preferredPath, stripeTopUp, type PaymentBrand, type RechargePath,
} from '../../domain/recharge/paymentRouting'
import { paymentChannelLabel } from '../../domain/recharge/status'
import { goToRedirect, submitFormPost } from '../../domain/recharge/paymentActions'
import { isRechargeOrderId, newIdempotencyKey, rememberPendingOrder, rememberRechargeReturnTo, rechargeResumeTarget } from './session'
import { parseSafeProductReturnTo } from '../../utils/returnTo'

const QUOTE_DEBOUNCE_MS = 400

type PathPreference = { brand: PaymentBrand; key?: string }
type SwitchSource = { id: string; totalPoints: string }
type VmqfoxFailure = { id: string; brand: PaymentBrand; totalPoints: string; reason: 'monitor_offline' | 'configuration_error' }

function boundMessage(code: 'below_min' | 'above_max' | 'step', config: RechargeConfig) {
  if (code === 'below_min') return `低于最低金额 ${formatCurrencyAmount(config.minAmountMinor, config.currency)}`
  if (code === 'above_max') return `高于最高金额 ${formatCurrencyAmount(config.maxAmountMinor, config.currency)}`
  return `金额必须按 ${formatCurrencyAmount(config.amountStepMinor, config.currency)} 递增`
}

interface RechargeCheckoutProps {
  returnTo?: string | null
  switchSourceId?: string | null
}

export default function RechargeCheckout(props: RechargeCheckoutProps) {
  const sessionKey = useAuthStore(getAuthSessionScopeKey)
  return <RechargeCheckoutSession key={sessionKey} {...props} sessionKey={sessionKey} />
}

function RechargeCheckoutSession({ returnTo, switchSourceId, sessionKey }: RechargeCheckoutProps & { sessionKey: string | null }) {
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user)
  const showToast = useAppStore(s => s.showToast)
  const [configs, setConfigs] = useState<RechargeConfig[]>([])
  const [bootState, setBootState] = useState<'loading' | 'disabled' | 'restricted' | 'error' | 'ready'>('loading')
  const [bootError, setBootError] = useState('')
  const [bootRetryKey, setBootRetryKey] = useState(0)
  const [currency, setCurrency] = useState('')
  const [amountInput, setAmountInput] = useState('')
  const [amountSource, setAmountSource] = useState<RechargeAmountSource>('custom')
  const [preference, setPreference] = useState<PathPreference | null>(null)
  const [switchSource, setSwitchSource] = useState<SwitchSource | null>(null)
  const [vmqFailure, setVmqFailure] = useState<VmqfoxFailure | null>(null)
  const [quote, setQuote] = useState<RechargeQuote | null>(null)
  const [quoteState, setQuoteState] = useState<'idle' | 'loading' | 'ready' | 'expired' | 'changed'>('idle')
  const [quoteError, setQuoteError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [recoveringQuote, setRecoveringQuote] = useState<RechargeQuote | null>(null)
  const [quoteRefresh, setQuoteRefresh] = useState(0)
  const [disabledPath, setDisabledPath] = useState<string | null>(null)
  const [refreshingConfig, setRefreshingConfig] = useState(false)
  const lastRouteRefresh = useRef<string | null>(null)
  const quoteGen = useRef(0)
  const payRequest = useRef<{ quoteId: string; key: string } | null>(null)
  const submittingRef = useRef(false)
  const mountedRef = useRef(false)
  useLayoutEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const ownsCheckout = () => mountedRef.current && getAuthSessionScopeKey(useAuthStore.getState()) === sessionKey

  const config = configs.find(item => item.currency === currency) ?? null
  const methods = useMemo(() => config
    ? paymentPaths(config).filter(item => paymentPathKey(item) !== disabledPath)
    : [], [config, disabledPath])
  const parsed = parseMajorInput(amountInput, currencyScale(currency))
  const amountMinor = parsed.ok ? parsed.minor : null
  const minimum = config ? minimumRechargeAmount(config, methods) : null
  const eligible = useMemo(() => config && amountMinor !== null
    ? methods.filter(item => canPayAmount(config, item, amountMinor))
    : [], [config, methods, amountMinor])
  const brandPaths = preference ? eligible.filter(item => item.brand === preference.brand) : eligible
  const exactPath = brandPaths.find(item => paymentPathKey(item) === preference?.key)
  const maintenance = config?.vmqfoxMaintenance?.active === true
  const maintenanceDefault = !preference && maintenance
    ? brandPaths.find(path => path.provider === 'stripe' && path.brand === 'wechat') : null
  const method = exactPath ?? (switchSource || preference?.brand === 'other' ? null : maintenanceDefault ?? preferredPath(brandPaths))
  const requestedBrand = preference?.brand ?? method?.brand
  const amountConfig = config && { ...config, minAmountMinor: minimum ?? config.minAmountMinor }
  const boundError = amountMinor !== null && amountConfig ? validateAmountBounds(amountMinor, amountConfig) : null
  const inlineError = boundError && amountConfig ? boundMessage(boundError, amountConfig)
    : !parsed.ok && parsed.reason === 'decimals' ? '小数位数超过该币种精度'
      : !parsed.ok && parsed.reason === 'format' ? '请输入有效金额' : ''
  const locked = submitting || !!recoveringQuote || refreshingConfig

  function openOrder(id: string) {
    if (!ownsCheckout()) return
    const params = new URLSearchParams({ order: id })
    const target = parseSafeProductReturnTo(returnTo)
    if (target) params.set('returnTo', target)
    navigate(`/recharge?${params}`)
  }

  useEffect(() => {
    let cancelled = false
    setBootState('loading')
    setBootError('')
    async function boot() {
      try {
        async function load(code: string) {
          try {
            return { ok: true as const, config: await getRechargeConfig(code) }
          } catch (err) {
            return { ok: false as const, code: getApiErrorCode(err) }
          }
        }
        const source = switchSourceId ? await getRechargeOrder(switchSourceId) : null
        if (cancelled) return
        if (source?.stripeSwitch?.successorOrderId) {
          openOrder(source.stripeSwitch.successorOrderId)
          return
        }
        if (source && (!source.stripeSwitch?.eligible || !source.stripeSwitch.paymentMethod)) {
          setBootError('原订单当前无法改用 Stripe')
          setBootState('error')
          return
        }
        const first = await load(source?.currency ?? 'CNY')
        if (cancelled) return
        if (!first.ok && first.code === 'RECHARGE_ADMIN_NOT_ELIGIBLE') {
          setBootState('restricted')
          return
        }
        const results = source || (first.ok && first.config.mode === 'admin_sandbox') ? [first]
          : [first, ...await Promise.all(RECHARGE_CURRENCIES.filter(code => code !== 'CNY').map(load))]
        if (cancelled) return
        if (results.every(item => !item.ok && item.code === 'RECHARGE_DISABLED')) {
          setBootState('disabled')
          return
        }
        const loaded = results.flatMap(item => item.ok ? [item.config] : [])
        if (!loaded.length) {
          setBootState('error')
          return
        }
        setConfigs(loaded)
        setCurrency(loaded[0].currency)
        if (source?.stripeSwitch?.paymentMethod) {
          const targetKey = `stripe:${source.stripeSwitch.paymentMethod}`
          const path = paymentPaths(loaded[0]).find(item => paymentPathKey(item) === targetKey)
          if (!path || !canPayAmount(loaded[0], path, source.amountMinor)) {
            setBootError('原金额当前无法通过同品牌 Stripe 支付')
            setBootState('error')
            return
          }
          setAmountInput(formatMinorUnits(source.amountMinor, currencyScale(source.currency)).replace(/,/g, ''))
          setPreference({ brand: path.brand, key: targetKey })
          setSwitchSource({ id: source.orderId, totalPoints: source.totalPoints })
        }
        setBootState('ready')
      } catch (err) {
        if (!cancelled) {
          setBootError(getApiErrorMessage(err, '请稍后重试。'))
          setBootState('error')
        }
      }
    }
    void boot()
    return () => { cancelled = true }
  }, [switchSourceId, bootRetryKey])

  function resetQuote() {
    quoteGen.current += 1
    setQuote(null)
    setQuoteState('idle')
    setQuoteError('')
  }

  function selectPath(path: RechargePath) {
    resetQuote()
    setVmqFailure(null)
    setPreference({ brand: path.brand, key: paymentPathKey(path) })
    setQuoteRefresh(count => count + 1)
  }

  function changeAmount(value: string, source: RechargeAmountSource) {
    if (!preference && method && quoteState === 'ready') setPreference({ brand: method.brand })
    resetQuote()
    setVmqFailure(null)
    setDisabledPath(null)
    lastRouteRefresh.current = null
    setQuoteRefresh(count => count + 1)
    setAmountSource(source)
    setAmountInput(value)
  }

  function changeCurrency(code: string) {
    if (code === currency) return
    changeAmount('', 'custom')
    setPreference(null)
    setCurrency(code)
  }

  async function refreshRouting(reason: string, path: RechargePath) {
    const refreshKey = `${currency}:${paymentPathKey(path)}:${reason}`
    if (!ownsCheckout() || lastRouteRefresh.current === refreshKey) return
    lastRouteRefresh.current = refreshKey
    setRefreshingConfig(true)
    setPreference(previous => previous ?? { brand: path.brand })
    if (reason === 'provider_disabled') setDisabledPath(paymentPathKey(path))
    try {
      const latest = await getRechargeConfig(currency)
      if (ownsCheckout()) setConfigs(previous => previous.map(item => item.currency === latest.currency ? latest : item))
    } catch (err) {
      if (ownsCheckout()) setQuoteError(getApiErrorMessage(err, '无法刷新支付选项，请重新加载'))
    } finally {
      if (ownsCheckout()) setRefreshingConfig(false)
    }
  }

  const activeMethodKey = method ? paymentPathKey(method) : null
  useEffect(() => {
    if (!config || !method || amountMinor === null || vmqFailure || recoveringQuote || refreshingConfig) return
    const gen = ++quoteGen.current
    setQuote(null)
    setQuoteState('loading')
    setQuoteError('')
    const timer = window.setTimeout(() => {
      createRechargeQuote({
        currency: config.currency, amountMinor, amountSource,
        provider: method.provider, paymentMethod: method.paymentMethod,
        ...(switchSource ? { switchFromOrderId: switchSource.id } : {}),
      }).then(next => {
        if (quoteGen.current !== gen) return
        setQuote(next)
        setQuoteState('ready')
      }).catch(err => {
        if (quoteGen.current !== gen) return
        const reason = getApiFieldErrorMessage(err, 'reason')
        const id = getApiFieldErrorMessage(err, 'orderId')
        if (switchSource && getApiErrorCode(err) === 'CONFLICT' && isRechargeOrderId(id)) {
          openOrder(id)
          return
        }
        setQuoteError(getApiErrorMessage(err, '报价失败'))
        setQuoteState('idle')
        if (reason === 'provider_disabled' || (reason === 'maintenance' && !maintenance)) {
          void refreshRouting(reason, method)
        }
      })
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      quoteGen.current += 1
      window.clearTimeout(timer)
    }
  }, [config, activeMethodKey, amountSource, amountMinor, quoteRefresh, switchSource, vmqFailure, recoveringQuote, refreshingConfig])

  useEffect(() => {
    if (!quote || quoteState !== 'ready') return
    const timer = window.setTimeout(() => setQuoteState('expired'), Math.max(0, Date.parse(quote.expiresAt) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [quote, quoteState])

  const quoteMatchesSelection = quote && config && method && quote.currency === config.currency
    && quote.amountMinor === amountMinor && quote.provider === method.provider && quote.paymentMethod === method.paymentMethod
  async function handlePay() {
    const purchaseQuote = recoveringQuote ?? (quoteState === 'ready' && quoteMatchesSelection && !vmqFailure ? quote : null)
    if (!purchaseQuote || submittingRef.current || !ownsCheckout()) return
    submittingRef.current = true
    setSubmitting(true)
    if (payRequest.current?.quoteId !== purchaseQuote.quoteId) {
      payRequest.current = { quoteId: purchaseQuote.quoteId, key: newIdempotencyKey() }
    }
    try {
      const target = parseSafeProductReturnTo(returnTo)
      const order = target
        ? await createRechargeOrder(purchaseQuote.quoteId, payRequest.current.key, rechargeResumeTarget(target))
        : await createRechargeOrder(purchaseQuote.quoteId, payRequest.current.key)
      if (!ownsCheckout()) return
      rememberRechargeReturnTo(order.orderId, target)
      const action = order.action
      if (action?.type === 'redirect') {
        rememberPendingOrder(order.orderId)
        goToRedirect(action.url)
      } else if (action?.type === 'form_post') {
        rememberPendingOrder(order.orderId)
        submitFormPost(action)
      } else {
        openOrder(order.orderId)
      }
    } catch (err) {
      if (!ownsCheckout()) return
      const code = getApiErrorCode(err)
      const reason = getApiFieldErrorMessage(err, 'reason')
      const orderId = getApiFieldErrorMessage(err, 'orderId')
      if (code === 'PAYMENT_PROVIDER_UNAVAILABLE' && (reason === 'monitor_offline' || reason === 'configuration_error')
        && isRechargeOrderId(orderId) && method?.provider === 'vmqfox') {
        resetQuote()
        setRecoveringQuote(null)
        setPreference({ brand: method.brand, key: paymentPathKey(method) })
        setVmqFailure({ id: orderId, brand: method.brand, totalPoints: purchaseQuote.totalPoints, reason })
      } else if ((code === 'PAYMENT_STATE_UNKNOWN' || switchSource) && isRechargeOrderId(orderId)) {
        openOrder(orderId)
      } else if (reason === 'maintenance' || reason === 'provider_disabled') {
        resetQuote()
        setRecoveringQuote(null)
        if (method) await refreshRouting(reason, method)
      } else if (code === 'RECHARGE_QUOTE_EXPIRED' || code === 'RECHARGE_QUOTE_CHANGED'
        || (purchaseQuote.provider === 'stripe' && code === 'BAD_REQUEST')) {
        setRecoveringQuote(null)
        setQuote(null)
        setQuoteState(code === 'RECHARGE_QUOTE_EXPIRED' ? 'expired' : 'changed')
        setQuoteError(code === 'RECHARGE_QUOTE_CHANGED' ? '支付能力已变化，请重新报价'
          : code === 'BAD_REQUEST' ? 'Stripe 未能创建付款，请核对金额后重新报价' : '')
      } else if (code === 'RECHARGE_AMOUNT_BELOW_MINIMUM') {
        setRecoveringQuote(null)
        setQuote(null)
        setQuoteState('idle')
        setQuoteError(getApiErrorMessage(err, '金额低于当前最低收款额，请提高充值金额'))
      } else if (code === 'PAYMENT_STATE_UNKNOWN' || code === 'CONFLICT' || code === 'INTERNAL_SERVER_ERROR' || code === undefined) {
        setRecoveringQuote(purchaseQuote)
        showToast(getApiErrorMessage(err, '支付结果待确认，请查询原付款'), 'error')
      } else {
        setRecoveringQuote(null)
        showToast(getApiErrorMessage(err, '创建支付失败'), 'error')
      }
    } finally {
      submittingRef.current = false
      if (ownsCheckout()) setSubmitting(false)
    }
  }

  function pickSuggested(value: string) {
    changeAmount(formatMinorUnits(value, currencyScale(currency)).replace(/,/g, ''), 'suggested')
  }

  if (bootState === 'loading') {
    return (
      <div className="space-y-5" role="status" aria-label="正在加载充值配置" data-testid="recharge-checkout-loading">
        <Skeleton className="h-32 w-full rounded-xl" />
        <div className="card space-y-5">
          <div className="space-y-3">
            <Skeleton className="h-5 w-24" />
            <div className="flex gap-2">
              <Skeleton className="h-11 w-20 rounded-lg" />
              <Skeleton className="h-11 w-20 rounded-lg" />
            </div>
          </div>
          <div className="space-y-3">
            <Skeleton className="h-5 w-24" />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Skeleton className="h-14 rounded-lg" />
              <Skeleton className="h-14 rounded-lg" />
              <Skeleton className="h-14 rounded-lg" />
              <Skeleton className="h-14 rounded-lg" />
            </div>
          </div>
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      </div>
    )
  }

  if (bootState === 'restricted') {
    return (
      <div className="card" data-testid="recharge-admin-restricted">
        <EmptyState icon={Wallet} spotIcon="empty-wallet" title="管理账号不能新开充值"
          description="已有订单仍可通过充值记录查询和结清。" />
      </div>
    )
  }

  if (bootState === 'disabled') {
    return (
      <div className="card" data-testid="recharge-disabled">
        <EmptyState icon={Wallet} spotIcon="empty-wallet" title="充值暂未开放" description="当前环境未启用充值，请稍后再试。" />
      </div>
    )
  }

  if (bootState === 'error' || !config) {
    return (
      <div className="card">
        <ErrorState
          title="无法加载充值"
          description={bootError || '请检查网络后重试'}
          onRetry={() => setBootRetryKey((k) => k + 1)}
          testId="recharge-boot-error"
        />
      </div>
    )
  }

  const noProvider = methods.length === 0
  const canSubmit = !!recoveringQuote || (quoteMatchesSelection && quoteState === 'ready' && !vmqFailure)
  const stripeFallback = vmqFailure ? eligible.find(item => item.provider === 'stripe' && item.brand === vmqFailure.brand) : null
  const offerTopUp = vmqFailure ? !stripeFallback : maintenance && eligible.length === 0
  const topUp = offerTopUp && amountMinor !== null
    ? stripeTopUp(config, methods, amountMinor, requestedBrand) : null
  const extraPaths = methods.filter(path => path.brand === 'other'
    || (path.provider === 'stripe' && (path.brand === 'wechat' || path.brand === 'alipay'))
    || preferredPath(methods.filter(item => item.brand === path.brand)) !== path)
  const pathClass = (selected: boolean) => `min-h-11 min-w-0 px-3 py-2 rounded-lg text-sm font-semibold border text-left ${selected
    ? 'bg-[var(--color-primary-tint)] text-[var(--color-primary)] border-[var(--color-primary)]'
    : 'bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)]'}`

  return (
    <div className="space-y-5" data-testid="recharge-checkout">
      {config.mode === 'admin_sandbox' && (
        <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100" data-testid="recharge-admin-sandbox-banner">
          <p className="font-heading font-black">SANDBOX ONLY / 不会产生真实扣款</p>
          <p className="mt-1 text-sm">仅管理员可通过当前 MFA 会话确认成功，积分只进入独立沙箱余额。</p>
        </div>
      )}
      <div
        className="relative overflow-hidden rounded-xl p-6 sm:p-8 text-white shadow-md"
        style={{ background: 'linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-hover) 100%)' }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-end">
          <div>
            <p className="text-white/85 font-medium mb-1 text-sm flex items-center gap-1.5">
              <Wallet className="w-4 h-4" /> 当前通用积分
            </p>
            <h2 className="font-heading text-4xl sm:text-5xl font-bold tracking-tight tabular-nums">
              {(user?.generalPoints ?? user?.points) != null
                ? (user?.generalPoints ?? user?.points)!.toLocaleString('zh-CN')
                : '--'}
            </h2>
            <p className="mt-2 text-xs text-white/85">
              充值到账为通用积分，长期有效且支持全额消费
            </p>
          </div>
          {user?.checkinPoints != null && (
            <div className="rounded-xl bg-white/10 border border-white/15 px-4 py-3 backdrop-blur-xs">
              <p className="text-white/90 text-xs font-medium flex items-center gap-1.5">
                <NexuDotIcon size={18} /> 纽粒 <span className="font-mono text-[10px] opacity-80">NexuDot</span>
              </p>
              <p className="mt-1 font-heading text-2xl font-bold tabular-nums">
                {user.checkinPoints.toLocaleString('zh-CN')}
              </p>
              <p className="mt-0.5 text-[11px] text-white/80">
                签到获得，下单最高抵 {formatCapBpsPercent(user.checkinDeductMaxBps ?? 2000)}
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="card space-y-5">
        <div>
          <h3 className="font-heading font-bold text-[var(--color-text)] mb-3">选择币种</h3>
          <div className="flex flex-wrap gap-2" data-testid="recharge-currency">
            {configs.map((item) => (
              <button
                key={item.currency}
                type="button"
                disabled={locked || !!switchSource}
                onClick={() => changeCurrency(item.currency)}
                className={`min-h-11 min-w-0 px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                  currency === item.currency
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] border-[var(--color-primary)]'
                    : 'bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)]'
                }`}
              >
                {item.currency}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h3 className="font-heading font-bold text-[var(--color-text)] mb-3">推荐金额</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {config.suggestedAmounts.map((item) => (
              <button
                key={item.amountMinor}
                type="button"
                data-testid={`recharge-suggested-${item.amountMinor}`}
                disabled={locked || !!switchSource || !methods.some(path => canPayAmount(config, path, item.amountMinor))}
                onClick={() => pickSuggested(item.amountMinor)}
                className={`min-h-11 min-w-0 px-2 py-2 rounded-lg text-sm font-semibold border whitespace-nowrap overflow-visible ${
                  amountSource === 'suggested' && parsed.ok && parsed.minor === item.amountMinor
                    ? 'bg-[var(--color-primary-tint)] text-[var(--color-primary)] border-[var(--color-primary)]'
                    : 'bg-[var(--color-surface)] text-[var(--color-text)] border-[var(--color-border)]'
                }`}
              >
                {formatCurrencyAmount(item.amountMinor, config.currency)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="font-heading font-bold text-[var(--color-text)] mb-2 block" htmlFor="recharge-amount-custom">
            自定义金额
          </label>
          <div className="flex items-center gap-2">
            <span className="text-[var(--color-text-muted)] font-semibold">{config.currency === 'USD' ? '$' : '¥'}</span>
            <input
              id="recharge-amount-custom"
              data-testid="recharge-amount-custom"
              inputMode="decimal"
              autoComplete="off"
              value={amountInput}
              disabled={locked || !!switchSource}
              onChange={e => changeAmount(e.target.value, 'custom')}
              placeholder={minimum ? formatMinorUnits(minimum, currencyScale(currency)) : undefined}
              className="input w-full min-w-0"
            />
          </div>
          <p className="text-xs text-[var(--color-text-muted)] mt-2">
            {minimum && <>最低 {formatCurrencyAmount(minimum, config.currency)}，</>}最高 {formatCurrencyAmount(config.maxAmountMinor, config.currency)}
            ，步进 {formatCurrencyAmount(config.amountStepMinor, config.currency)}
          </p>
          {inlineError && (
            <p className="text-sm text-[var(--color-danger)] mt-2" data-testid="recharge-amount-error">
              {inlineError}
            </p>
          )}
        </div>

        <div>
          <h3 className="font-heading font-bold text-[var(--color-text)] mb-3">支付方式</h3>
          {maintenance && <p data-testid="recharge-maintenance" role="status" className="mb-3 text-sm text-[var(--color-warning-accent)]">小额扫码支付维护中</p>}
          {noProvider && !maintenance ? (
            <div data-testid="recharge-no-provider">
              <EmptyState compact icon={Wallet} spotIcon="empty-wallet" title="暂无可用支付方式" description="当前币种没有已启用的支付渠道。" />
            </div>
          ) : !noProvider && <>
            <div className="grid gap-2 sm:grid-cols-3">
              {paymentBrands.filter(([brand]) => config.mode !== 'admin_sandbox' || methods.some(path => path.brand === brand))
                .map(([brand, label]) => {
                  const path = preferredPath((amountMinor === null ? methods : eligible).filter(item => item.brand === brand))
                  return <button key={brand} type="button" className={pathClass(requestedBrand === brand)}
                    aria-pressed={requestedBrand === brand}
                    disabled={!path || locked || !!switchSource}
                    onClick={() => {
                      resetQuote()
                      setVmqFailure(null)
                      setPreference({ brand })
                      setQuoteRefresh(count => count + 1)
                    }}>
                    {config.mode === 'admin_sandbox' && brand === 'card' ? '模拟支付 · 银行卡' : label}
                  </button>
                })}
            </div>
            {method?.provider === 'vmqfox' && <p className="mt-2 text-sm">在本页扫码</p>}
            {method?.provider === 'stripe' && <p className="mt-2 text-sm">前往 Stripe 收银台</p>}
            {!method && amountMinor !== null && !inlineError && !vmqFailure && (
              <p className="mt-2 text-sm text-[var(--color-text-muted)]">当前金额没有可用的付款路径，请调整金额或选择可用支付方式。</p>
            )}
            {extraPaths.length > 0 && <details className="mt-3">
              <summary className="cursor-pointer text-sm font-semibold">更多支付选项</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {extraPaths.map(item => (
                  <button key={paymentPathKey(item)} type="button" className={pathClass(activeMethodKey === paymentPathKey(item))}
                    disabled={locked || !!switchSource || (amountMinor !== null && !eligible.includes(item))}
                    onClick={() => selectPath(item)}>
                    {paymentChannelLabel(item.provider, item.paymentMethod, 'user')}
                    {item.provider === 'stripe' && <span className="block text-xs font-normal">前往 Stripe 收银台</span>}
                  </button>
                ))}
              </div>
            </details>}
          </>}
          {vmqFailure && <div className="mt-3 space-y-2" role="alert">
            <p>{vmqFailure.reason === 'monitor_offline'
              ? '扫码支付暂不可用，原订单未创建付款。'
              : '扫码支付配置暂不可用，原订单未创建付款。'}</p>
            {stripeFallback ? <button type="button" className="btn-secondary" onClick={() => {
              setSwitchSource({ id: vmqFailure.id, totalPoints: vmqFailure.totalPoints })
              selectPath(stripeFallback)
            }}>改用 Stripe</button> : <button type="button" className="btn-primary" onClick={() => {
              resetQuote()
              setVmqFailure(null)
              setQuoteRefresh(count => count + 1)
            }}>重新发起</button>}
          </div>}
          {topUp && <button type="button" className="btn-secondary mt-3" disabled={locked || !!switchSource} onClick={() => {
            pickSuggested(topUp.amountMinor)
            setAmountSource('custom')
            selectPath(topUp.path)
          }}>
            调整至 {formatCurrencyAmount(topUp.amountMinor, currency)}，改用 Stripe（{paymentBrands.find(([brand]) => brand === topUp.path.brand)?.[1]}）
          </button>}
        </div>

        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-2" data-testid="recharge-quote-status">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-[var(--color-text-muted)]">支付金额</span>
            <span className="font-bold text-[var(--color-text)] whitespace-nowrap">
              {quote ? formatCurrencyAmount(quote.amountMinor, quote.currency) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-[var(--color-text-muted)]">获得积分</span>
            <span className="font-bold text-[var(--color-cta)] inline-flex items-center gap-1 whitespace-nowrap">
              <Coins className="w-4 h-4" />
              {quote ? formatPoints(quote.totalPoints) : '—'}
            </span>
          </div>
          {quoteState === 'loading' && (
            <p className="text-sm text-[var(--color-text-muted)] flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> 正在报价…
            </p>
          )}
          {switchSource && quote && switchSource.totalPoints !== quote.totalPoints && (
            <p role="status" className="text-sm text-[var(--color-warning-accent)]">获得积分已变化，请核对新报价后确认。</p>
          )}
          {recoveringQuote && <p role="status" className="text-sm">付款结果待确认。查询会使用原付款请求。</p>}
          {quoteState === 'expired' && !recoveringQuote && (
            <p className="text-sm text-[var(--color-warning-accent)]" data-testid="recharge-quote-expired">
              报价已过期，请重新报价
            </p>
          )}
          {quoteState === 'changed' && (
            <p className="text-sm text-[var(--color-warning-accent)]" data-testid="recharge-quote-changed">
              {quoteError || '报价已变化，请重新确认'}
            </p>
          )}
          {!recoveringQuote && (quoteState === 'expired' || quoteState === 'changed') && (
            <button
              type="button"
              className="btn-secondary mt-2 min-h-10 px-3"
              disabled={submitting}
              onClick={() => setQuoteRefresh((value) => value + 1)}
            >
              重新报价
            </button>
          )}
          {quoteError && quoteState !== 'changed' && (
            <p className="text-sm text-[var(--color-danger)]">{quoteError}</p>
          )}
        </div>

        <button
          type="button"
          data-testid="recharge-pay"
          disabled={submitting || refreshingConfig || !canSubmit}
          onClick={() => void handlePay()}
          className="btn-cta w-full min-h-12"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {submitting ? '创建支付中…' : recoveringQuote ? '查询付款结果' : config.mode === 'admin_sandbox' ? '创建沙箱订单' : '去支付'}
        </button>
      </div>
    </div>
  )
}
