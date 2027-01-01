import { optionalFulfillmentHandler } from './bootstrap/optionalFulfillment.js'
// Registers fulfillment providers before any route or job can use the registry.
import './bootstrap/extensions.js'
import { productVideoRoutes } from './modules/productVideos/routes.js'
import { timingSafeEqual } from 'node:crypto'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import cookieParser from 'cookie-parser'
import { config } from './config/index.js'
import { classifyClientIp, routeGroupOf } from './lib/clientIp.js'
import { initErrorReporter } from './lib/errorReporter.js'
import { logger } from './lib/logger.js'
import { refreshCsAiQueueMetricsForScrape } from './lib/csAiQueueMetrics.js'
import { rateLimitedTotal, registry } from './lib/metrics.js'
import { metricsMiddleware } from './middlewares/metrics.js'
import { requestLogger } from './middlewares/requestLogger.js'
import { errorHandler } from './middlewares/errorHandler.js'
import healthRoutes from './modules/health/routes.js'
import { authRoutes } from './modules/auth/routes.js'
import { historyIpLimit, historyPath, historyRoutes, noStoreHistory, rejectWhenHistoryOff } from './modules/browsingHistory/routes.js'
import { productRoutes } from './modules/products/routes.js'
import { shareLinkRoutes } from './modules/products/shareLinkRoutes.js'
import { pointRoutes } from './modules/points/routes.js'
import { chatBindRoutes } from './modules/chatbot/bindRoutes.js'
import { orderReviewRoutes, productReviewRoutes, reviewRoutes } from './modules/reviews/routes.js'
import { orderRoutes } from './modules/orders/routes.js'
import { checkoutRoutes } from './modules/checkout/routes.js'
import { valuePolicyRoutes } from './modules/valuePolicy/routes.js'
import { rechargeRoutes } from './modules/recharge/routes.js'
import { adminRoutes } from './modules/admin/routes.js'
import { merchantRoutes } from './modules/merchant/routes.js'
import { dashboardRoutes } from './modules/dashboard/routes.js'
import { leaderboardRoutes } from './modules/leaderboard/routes.js'
import { inviteRoutes } from './modules/invite/routes.js'
import { uploadsRoutes } from './modules/uploads/routes.js'
import { deliveryFileRoutes } from './modules/uploads/deliveryFileRoutes.js'
import { configRoutes } from './modules/config/routes.js'
import { announcementRoutes } from './modules/announcements/routes.js'
import { notificationRoutes } from './modules/notifications/routes.js'
import { banAppealRoutes, merchantSupportRoutes, supportRoutes } from './modules/support/routes.js'
import { adminCsBillingRouter, merchantCsBillingRouter } from './modules/customerServiceBilling/index.js'
import { adminCsConfigRouter, merchantCsConfigRouter } from './modules/merchantCustomerService/index.js'
import { merchantPreSalesRoutes, preSalesRoutes } from './modules/preSales/routes.js'
import { pushRoutes } from './modules/push/routes.js'
import { portableRestoreBootstrapRoutes } from './modules/portable-backups/bootstrap-routes.js'
import { legalRoutes } from './modules/legal/routes.js'
import { publicSponsoredRouter } from './modules/merchandising/promotions/publicRoutes.js'
import { publicEditorialRouter, adminEditorialRouter } from './modules/merchandising/editorial/routes.js'
import { merchantPromotionRouter, adminPromotionRouter } from './modules/merchandising/promotions/routes.js'
import { merchantEntitlementRouter, adminEntitlementRouter } from './modules/merchandising/entitlements/routes.js'
import { merchandisingAdminRouter } from './integrations/cmi/merchandisingAdminRoutes.js'
import { paymentWebhookRoutes } from './modules/payment/webhooks/routes.js'
import { productTemplateRoutes } from './modules/catalog/templates/routes.js'
import { chatBotRoutes } from './modules/chatbot/routes.js'
import { mediaBotV2Routes } from './modules/mediaEntitlements/botV2Routes.js'
import { mediaWebRoutes } from './modules/mediaEntitlements/webRoutes.js'
import { recommendationEventRoutes } from './modules/recommendationEvents/routes.js'
import { shopRoutes } from './modules/shops/routes.js'
import { storefrontRoutes } from './modules/storefront/routes.js'
import { trafficRoutes } from './modules/traffic/routes.js'

const app = express()

// Product.ratingSum is an internal bigint. Explicit public projections omit it,
// and this boundary covers established admin/merchant responses built from whole rows.
app.set('json replacer', (key: string, value: unknown) => key === 'ratingSum' && typeof value === 'bigint' ? undefined : value)

// Behind nginx in production, express-rate-limit needs the real client IP
// from X-Forwarded-For. Setting trust proxy here makes req.ip reflect the
// client IP (not nginx's internal IP), so per-IP rate limiting actually works.
// Hop count is a canonical integer: 0 disables forwarded-header trust.
app.set('trust proxy', config.trustProxy)

initErrorReporter()

function observeRateLimit(limiter: 'api' | 'payment_webhook' | 'metrics_auth') {
  return (
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
    options: { statusCode: number; message: unknown },
  ) => {
    const routeGroup = routeGroupOf(req.originalUrl ?? req.path)
    rateLimitedTotal.inc({ limiter, route_group: routeGroup })
    logger.info(
      { limiter, routeGroup, ipClass: classifyClientIp(req.ip) },
      'rate limited',
    )
    res.status(options.statusCode).json(options.message)
  }
}

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => config.apiRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  // SSE connection admission has a dedicated 60-second limiter and hard
  // connection caps. Do not also charge each connect/reconnect against the
  // general REST budget: the two windows otherwise couple independently
  // bounded stream churn to unrelated API availability.
  skip: req => req.method === 'GET' && req.path === '/notifications/stream',
  handler: observeRateLimit('api'),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})

app.use(requestLogger)
// SEC-09: HSTS belongs to the edge (one policy for every response and
// subdomain); emitting it here too sent two conflicting headers on /api.
app.use(helmet({ strictTransportSecurity: false }))
app.use(cors({
  origin: config.frontendOrigin,
  credentials: true,
}))
app.use(cookieParser())

const paymentWebhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: observeRateLimit('payment_webhook'),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})
// Provider webhooks must see the raw body and must not share the generic /api limiter.
app.use('/api/payment/webhooks', paymentWebhookLimiter, paymentWebhookRoutes)

// v2 verifies the original wire bytes. Mount before the JSON parser and v1
// bot signature middleware; its own host/user admission limits apply here.
export const externalBotWebhook = optionalFulfillmentHandler('rawBotRoutes')
app.use('/api/bot/v2/xboard', externalBotWebhook)
app.use('/api/bot/v2/media', mediaBotV2Routes)

const ADMIN_NETWORK_DETAIL_PATH_PATTERN =
  /^\/api\/admin\/users\/[^/]+\/(?:sessions|security-events)\/[^/]+\/network\/?$/i

// Sensitive admin network-detail paths must emit non-cacheable headers on every
// outcome, including absolute-form request targets, malformed percent-encoding,
// early JSON parse failures (400/413), global rate-limit rejections (429), and
// 401/403 rejections in the earliest `/api/admin` routers. Matching Express's
// undecoded `req.path` strips scheme/host/query while avoiding dynamic param
// `decodeURIComponent` before `apiLimiter` runs.
app.use((req, res, next) => {
  if (ADMIN_NETWORK_DETAIL_PATH_PATTERN.test(req.path || '')) {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
  }
  next()
})

// Keep optional history traffic out of the generic commerce API limits.
app.use(
  historyPath, noStoreHistory, rejectWhenHistoryOff, historyIpLimit, express.json({ limit: '2kb' }),
  metricsMiddleware, optionalFulfillmentHandler('runtimeContext'), historyRoutes,
)
app.use(express.json({ limit: '1mb' }))
app.use(metricsMiddleware)

app.use('/api/health', healthRoutes)

// /api/metrics sits before the generic /api limiter so scrapes never compete
// with user traffic; only failed token attempts count against this budget.
const metricsAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: observeRateLimit('metrics_auth'),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: '请求过于频繁，请稍后再试',
    },
  },
})

function metricsTokenMatches(header: string | undefined, token: string) {
  const expected = Buffer.from(`Bearer ${token}`)
  const actual = Buffer.from(header ?? '')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

app.get('/api/metrics', metricsAuthLimiter, async (req, res) => {
  if (config.metricsToken && !metricsTokenMatches(req.headers.authorization, config.metricsToken)) {
    res.status(401).type('text/plain').send('unauthorized')
    return
  }

  try {
    await refreshCsAiQueueMetricsForScrape()
    res.set('Content-Type', registry.contentType)
    res.send(await registry.metrics())
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error'
    res.status(500).type('text/plain').send(`metrics error: ${message}`)
  }
})

app.use('/api', apiLimiter)
app.use('/api', optionalFulfillmentHandler('runtimeContext'))

app.use('/api/auth', authRoutes)
app.use('/api/traffic', trafficRoutes)
app.use('/api/recommendations', recommendationEventRoutes)
app.use('/api/shops', shopRoutes)
app.use('/api/storefront', storefrontRoutes)
// Public Merch shelves must precede Product `/:id`, otherwise Express would
// parse `sponsored`/`editorial` as a product id.
app.use('/api/products', publicSponsoredRouter)
app.use('/api/products', publicEditorialRouter)
app.use('/api/products', shareLinkRoutes)
app.use('/api', productVideoRoutes)
// Reviews and chat binding own their routes; they share a prefix with the
// product / order / points routers, so each must mount before that router.
app.use('/api/products', productReviewRoutes)
app.use('/api/products', productRoutes)
app.use('/api/points', chatBindRoutes)
app.use('/api/points', pointRoutes)
app.use('/api/leaderboard', leaderboardRoutes)
app.use('/api/invites', inviteRoutes)
app.use('/api/orders', orderReviewRoutes)
app.use('/api/orders', orderRoutes)
app.use('/api/reviews', reviewRoutes)
app.use('/api/checkout', checkoutRoutes)
app.use('/api/value-policy', valuePolicyRoutes)
app.use('/api/recharge', rechargeRoutes)
app.use('/api/faka-bridge', optionalFulfillmentHandler('buyerRoutes'))
app.use('/api/media', mediaWebRoutes)
// SPEC-CHAT-BOT-001: bot channel authenticates with HMAC, not user JWT, so it
// mounts outside the authenticated user chain.
app.use('/api/bot', chatBotRoutes)
app.use('/api/admin', adminPromotionRouter)
app.use('/api/admin', adminEditorialRouter)
app.use('/api/admin', adminEntitlementRouter)
app.use('/api/admin', merchandisingAdminRouter)
app.use('/api/admin/customer-service', adminCsBillingRouter)
app.use('/api/admin/customer-service', adminCsConfigRouter)
app.use('/api/admin', adminRoutes)
app.use('/api/merchant/dashboard', dashboardRoutes)
// Registration is intentionally outside the merchant-only subtree in
// merchantRoutes; it must reach its own authenticated/value-gate chain before
// the merchandising routers apply requireMerchant.
app.use('/api/merchant', merchantRoutes)
// Billing mounts BEFORE config and merchandising routers so suspended owners
// reach whitelisted read-only `/orders*` and `/entitlements*` reconciliation routes.
app.use('/api/merchant/customer-service', merchantCsBillingRouter)
app.use('/api/merchant/customer-service', merchantCsConfigRouter)
app.use('/api/merchant', merchantPromotionRouter)
app.use('/api/merchant', merchantEntitlementRouter)
// P5：交付文件路由先挂——uploads 里的 GET /:key 是贪婪参数路由，后挂会吞掉
// /delivery-signed/:token。
app.use('/api/uploads', deliveryFileRoutes)
app.use('/api/uploads', uploadsRoutes)
app.use('/api/product-templates', productTemplateRoutes)
app.use('/api/config', configRoutes)
app.use('/api/legal', legalRoutes)
app.use('/api/announcements', announcementRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/support', supportRoutes)
app.use('/api/ban-appeal', banAppealRoutes)
app.use('/api/pre-sales', preSalesRoutes)
app.use('/api/merchant-support/pre-sales', merchantPreSalesRoutes)
app.use('/api/merchant-support', merchantSupportRoutes)
app.use('/api/push', pushRoutes)
app.use('/api/portable-restore/bootstrap', portableRestoreBootstrapRoutes)

app.use(errorHandler)

export { app }
