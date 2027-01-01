import { startGovernanceWorker, stopGovernanceWorker } from './modules/governance/worker.js'
import { startVideoWorker, stopVideoWorker } from './modules/productVideos/worker.js'
import { app } from './app.js'
import { startOptionalFulfillmentWorkers, stopOptionalFulfillmentWatcher } from './bootstrap/optionalFulfillment.js'
import { config } from './config/index.js'
import { clearCacheProcessState } from './lib/cache.js'
import { logger } from './lib/logger.js'
import { prisma } from './lib/prisma.js'
import { quitRedis } from './lib/redis.js'
import { startWorkerWakeupSubscriber, stopWorkerWakeupSubscriber } from './lib/workerWakeup.js'
import { startOrderCron, stopOrderCron } from './modules/orders/cron.js'
import { startFileCleanupCron, stopFileCleanupCron } from './lib/fileCleanup.js'
import { startLowStockNotifyCron, stopLowStockNotifyCron } from './lib/lowStockNotify.js'
import { startSubscriptionRemindCron, stopSubscriptionRemindCron } from './lib/subscriptionRemind.js'
import { startSlaRemindCron, stopSlaRemindCron } from './lib/slaRemind.js'
import { startBookingRemindCron, stopBookingRemindCron } from './lib/bookingRemind.js'
import { startProvisionCron, stopProvisionCron } from './modules/orders/provisionCron.js'
import { startAcceptTimeoutCron, stopAcceptTimeoutCron } from './modules/orders/acceptTimeoutCron.js'
import { startDisputeTimerCron, stopDisputeTimerCron } from './modules/orders/disputeTimerCron.js'
import { startFulfillmentJobEngine, stopFulfillmentJobEngine } from './modules/fulfillment/jobProvider.js'
import { startFulfillmentBackgroundJobs, stopFulfillmentBackgroundJobs } from './modules/fulfillment/coordination.js'
import { startGrowthRewardCron, stopGrowthRewardCron } from './modules/auth/growthRewardCron.js'
import { startRegistrationMailWorker, stopRegistrationMailWorker } from './modules/auth/registrationMailWorker.js'
import { startAuthSessionRetentionCron, stopAuthSessionRetentionCron } from './modules/auth/sessionRetentionCron.js'
import { startPushCron, stopPushCron } from './modules/push/cron.js'
import { startLeaderboardCron, stopLeaderboardCron } from './modules/leaderboard/cron.js'
import { startLegalRetentionCron, stopLegalRetentionCron } from './modules/legal/cron.js'
import { startNotificationExpiryCron, stopNotificationExpiryCron } from './modules/notifications/expiryCron.js'
import { startRankingCron, stopRankingCron } from './modules/merchandising/ranking/index.js'
import { startCampaignLifecycleCron, stopCampaignLifecycleCron } from './modules/merchandising/promotions/lifecycle.js'
import { startEditorialLifecycleCron, stopEditorialLifecycleCron } from './modules/merchandising/editorial/cron.js'
import { startPartnerEntitlementCron, stopPartnerEntitlementCron } from './modules/merchandising/entitlements/cron.js'
import { getNotificationRealtimeHub } from './modules/notifications/realtime/hub.js'
import { getNotificationRealtimeLifecycle } from './modules/notifications/realtime/lifecycle.js'
import { startPaymentWorkers, stopPaymentWorkers } from './modules/payment/workers/index.js'
import { initPaymentMetrics } from './modules/payment/metrics.js'
import { startPaymentPayloadRetentionCron, stopPaymentPayloadRetentionCron } from './modules/payment/payloadRetention.js'
import { startRecommendationEventsCron, stopRecommendationEventsCron } from './modules/recommendationEvents/cron.js'
import { startTrafficCron, stopTrafficCron } from './modules/traffic/cron.js'
import { startSupportAutoCloseCron, stopSupportAutoCloseCron } from './modules/support/autoCloseCron.js'
import { startReceptionClaimTimeoutCron, stopReceptionClaimTimeoutCron } from './modules/support/claimTimeoutCron.js'
import { startCsPresenceSweepCron, stopCsPresenceSweepCron } from './modules/support/csPresenceSweepCron.js'
import { startPreSalesGraceCloseCron, stopPreSalesGraceCloseCron } from './modules/preSales/graceCloseCron.js'
import {
  startCsEntitlementLifecycleCron,
  stopCsEntitlementLifecycleCron,
} from './modules/customerServiceBilling/lifecycleCron.js'
import {
  startCsAiTaskReaperCron,
  startCsAiWorker,
  stopCsAiTaskReaperCron,
  stopCsAiWorker,
} from './modules/customerServiceAi/index.js'
import { initHistoryMetrics } from './modules/browsingHistory/metrics.js'
import { getHistoryQueue, startHistoryWorker, stopHistoryWorker } from './modules/browsingHistory/worker.js'

// Before listening: webhooks and payment workers must find every bounded
// alert series already at 0 so their first event is visible to increase().
logger.info({ series: initPaymentMetrics() }, 'payment metrics pre-initialized')
logger.info({ series: initHistoryMetrics() }, 'browsing history metrics pre-initialized')

const server = app.listen(config.port, () => {
  logger.info(
    {
      deployTopology: config.deployTopology,
      trustProxy: config.trustProxy,
      processRole: config.processRole,
      aiOutboundHardDisabled: config.ai.outboundHardDisabled,
    },
    `MoNexus API running at http://localhost:${config.port}`,
  )
  // PROCESS_ROLE=api serves requests only; another process (worker) owns the background jobs.
  if (config.processRole !== 'api') {
    startOrderCron()
    startFileCleanupCron()
    startLowStockNotifyCron()
    startSubscriptionRemindCron()
    startSlaRemindCron()
    startBookingRemindCron()
    startProvisionCron()
    startAcceptTimeoutCron()
    startDisputeTimerCron()
    startFulfillmentJobEngine()
    startFulfillmentBackgroundJobs()
    startWorkerWakeupSubscriber()
    startOptionalFulfillmentWorkers()
    startGrowthRewardCron()
    startRegistrationMailWorker()
    startAuthSessionRetentionCron()
    startPushCron()
    startLeaderboardCron()
    startLegalRetentionCron()
    startNotificationExpiryCron()
    startRankingCron()
    startCampaignLifecycleCron()
    startEditorialLifecycleCron()
    startPartnerEntitlementCron()
    startGovernanceWorker()
    startPaymentWorkers()
    startPaymentPayloadRetentionCron()
    startVideoWorker()
    startTrafficCron()
    startSupportAutoCloseCron()
    startReceptionClaimTimeoutCron()
    startCsPresenceSweepCron()
    startPreSalesGraceCloseCron()
    startCsEntitlementLifecycleCron()
    startCsAiTaskReaperCron()
    if (config.processRole === 'worker') {
      startCsAiWorker()
    }
    startRecommendationEventsCron()
    startHistoryWorker()
  }
  if (config.browsingHistory.mode === 'queued' && config.processRole === 'api') getHistoryQueue()
  if (config.notificationRealtime.enabled && config.processRole !== 'worker') {
    // Start the dedicated LISTEN listener once realtime is enabled; SSE clients only reach API processes.
    void getNotificationRealtimeLifecycle().start()
  }
})

let shuttingDown = false
let forceExitTimer: NodeJS.Timeout | null = null

async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return
  shuttingDown = true
  logger.info({ signal }, 'shutdown started')

  const lifecycle = getNotificationRealtimeLifecycle()
  const hub = getNotificationRealtimeHub()
  const graceMs = config.notificationRealtime.shutdownGraceMs

  // 1. Bound shutdown while allowing signed fulfillment responses to write back. Repeated signals only log (idempotent).
  forceExitTimer = setTimeout(() => {
    logger.error({ signal }, 'shutdown timeout, exiting')
    process.exit(1)
  }, config.processRole === 'api' ? 10_000 : 20_000)
  forceExitTimer.unref()
  lifecycle.beginDraining()

  // 2. Stop accepting new TCP/HTTP immediately; keep the completion promise.
  const serverClosePromise = new Promise<void>(resolve => {
    server.close(err => {
      if (err) logger.error({ err }, 'http server close failed')
      resolve()
    })
  })

  // 3. Synchronously stop all cron / background producers (no new business writes).
  stopOrderCron()
  stopFileCleanupCron()
  stopLowStockNotifyCron()
  stopSubscriptionRemindCron()
  stopSlaRemindCron()
  stopBookingRemindCron()
  stopProvisionCron()
  stopAcceptTimeoutCron()
  stopDisputeTimerCron()
  stopGrowthRewardCron()
  const registrationMailStopPromise = stopRegistrationMailWorker()
  stopAuthSessionRetentionCron()
  stopPushCron()
  stopLeaderboardCron()
  stopLegalRetentionCron()
  stopNotificationExpiryCron()
  stopRankingCron()
  stopCampaignLifecycleCron()
  stopEditorialLifecycleCron()
  stopPartnerEntitlementCron()
  const governanceStopPromise=stopGovernanceWorker()
  stopPaymentWorkers()
  stopPaymentPayloadRetentionCron()
  const videoStopPromise = stopVideoWorker()
  const workerWakeupStopPromise = stopWorkerWakeupSubscriber()
  const fulfillmentEngineStop = stopFulfillmentJobEngine()
  const fulfillmentStopPromise = Promise.all([fulfillmentEngineStop, stopOptionalFulfillmentWatcher().then(stopFulfillmentBackgroundJobs)])
  stopTrafficCron()
  stopSupportAutoCloseCron()
  stopReceptionClaimTimeoutCron()
  stopCsPresenceSweepCron()
  stopPreSalesGraceCloseCron()
  stopCsEntitlementLifecycleCron()
  stopCsAiTaskReaperCron()
  const csAiWorkerStopPromise = stopCsAiWorker()
  stopRecommendationEventsCron()
  const historyStopPromise = stopHistoryWorker()

  // 4. Drain SSE within the configured grace, then force-destroy leftovers.
  const drainPromise = (async () => {
    await hub.degradeAndDrain('server_shutdown', graceMs)
    await new Promise<void>(resolve => {
      const t = setTimeout(resolve, graceMs)
      t.unref?.()
    })
    await hub.closeAll()
  })()

  // 5. Stop the listener: clear probe / retry / generation timers and close client.
  const listenerStopPromise = lifecycle.stop()

  try {
    // 6. Wait for in-flight HTTP handlers to finish, then quit Redis / Prisma.
    await serverClosePromise
    await listenerStopPromise
    await drainPromise
    await governanceStopPromise
    await registrationMailStopPromise
    await videoStopPromise
    await workerWakeupStopPromise
    await fulfillmentStopPromise
    await csAiWorkerStopPromise
    await historyStopPromise
    await quitRedis()
    clearCacheProcessState()
    await prisma.$disconnect()
    if (forceExitTimer) clearTimeout(forceExitTimer)
    logger.info({ signal }, 'shutdown completed')
    process.exit(0)
  } catch (closeErr) {
    if (forceExitTimer) clearTimeout(forceExitTimer)
    logger.error({ err: closeErr }, 'shutdown failed')
    process.exit(1)
  }
}

process.on('SIGTERM', signal => void shutdown(signal))
process.on('SIGINT', signal => void shutdown(signal))
