import client from 'prom-client'

export const registry = new client.Registry()

client.collectDefaultMetrics({
  register: registry,
  prefix: 'monexus_',
})

export const httpRequestsTotal = new client.Counter({
  name: 'monexus_http_requests_total',
  help: 'Total HTTP requests by method, route, and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [registry],
})

export const rateLimitedTotal = new client.Counter({
  name: 'monexus_rate_limited_total',
  help: 'HTTP 429 responses by limiter name and coarse route group; labels never include raw IP',
  labelNames: ['limiter', 'route_group'] as const,
  registers: [registry],
})

export const httpRequestDuration = new client.Histogram({
  name: 'monexus_http_request_duration_seconds',
  help: 'HTTP request duration in seconds by method, route, and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
})

export const cacheHitsTotal = new client.Counter({
  name: 'monexus_cache_hits_total',
  help: 'Total cache hits by cache name',
  labelNames: ['name'] as const,
  registers: [registry],
})

export const cacheMissesTotal = new client.Counter({
  name: 'monexus_cache_misses_total',
  help: 'Total cache misses by cache name',
  labelNames: ['name'] as const,
  registers: [registry],
})

export const cacheErrorsTotal = new client.Counter({
  name: 'monexus_cache_errors_total',
  help: 'Total cache errors by cache name and operation',
  labelNames: ['name', 'op'] as const,
  registers: [registry],
})

export const cacheInvalidationsTotal = new client.Counter({
  name: 'monexus_cache_invalidations_total',
  help: 'Total cache invalidation attempts by cache name and scope',
  labelNames: ['name', 'scope'] as const,
  registers: [registry],
})

export const cacheInvalidationFailedTotal = new client.Counter({
  name: 'monexus_cache_invalidation_failed_total',
  help: 'Total failed cache invalidation attempts by scope',
  labelNames: ['scope'] as const,
  registers: [registry],
})

export const cacheFallbackDbTotal = new client.Counter({
  name: 'monexus_cache_fallback_db_total',
  help: 'Total DB fallbacks by cache name and reason',
  labelNames: ['name', 'reason'] as const,
  registers: [registry],
})

export const cacheNegativeHitsTotal = new client.Counter({
  name: 'monexus_cache_negative_hits_total',
  help: 'Total negative cache hits by cache name',
  labelNames: ['name'] as const,
  registers: [registry],
})

export const cacheInflightRequests = new client.Gauge({
  name: 'monexus_cache_inflight_requests',
  help: 'Current process-local cache singleflight requests by cache name',
  labelNames: ['name'] as const,
  registers: [registry],
})

export const cacheValueBytes = new client.Histogram({
  name: 'monexus_cache_value_bytes',
  help: 'Serialized cache value size in bytes by cache name',
  labelNames: ['name'] as const,
  buckets: [512, 1024, 4096, 16_384, 65_536, 262_144, 524_288, 1_048_576],
  registers: [registry],
})

export const cacheFillDuration = new client.Histogram({
  name: 'monexus_cache_fill_duration_seconds',
  help: 'Cache fallback fill duration in seconds by cache name',
  labelNames: ['name'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
})

export const notificationCreatedCounter = new client.Counter({
  name: 'notification_created_total',
  help: 'Total notifications created',
  labelNames: ['event_type', 'recipient_role'] as const,
  registers: [registry],
})

export const redisCommandDuration = new client.Histogram({
  name: 'monexus_redis_command_duration_seconds',
  help: 'Redis command duration in seconds by operation',
  labelNames: ['op'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.08, 0.1, 0.25, 0.5, 1],
  registers: [registry],
})

export const redisCircuitState = new client.Gauge({
  name: 'monexus_redis_circuit_state',
  help: 'Redis circuit state: 0 closed, 1 open',
  labelNames: ['state'] as const,
  registers: [registry],
})

export const redisStatus = new client.Gauge({
  name: 'monexus_redis_status',
  help: 'Redis status: 0 disabled, 1 ok, 2 degraded',
  labelNames: ['status'] as const,
  registers: [registry],
})

// --- Registration abuse protection ---
//
// These dimensions are deliberately finite and code-owned. Never pass raw
// email/IP/user/invite-code/provider-error data to a Prometheus label: one
// unbounded label would turn the monitoring endpoint into an identifier store
// and can exhaust the metrics process.

export const ABUSE_METRIC_FLOWS = [
  'registration',
  'challenge',
  'verification_email',
  'password_reset',
  'email_verification',
  'referral',
  'reward',
] as const
export type AbuseMetricFlow = typeof ABUSE_METRIC_FLOWS[number]

export const ABUSE_METRIC_OUTCOMES = [
  'attempted',
  'accepted',
  'rejected',
  'rate_limited',
  'failed',
  'unavailable',
  'succeeded',
  'qualified',
  'quota_exhausted',
  'granted',
  'voided',
  'suspended',
  'restored',
] as const
export type AbuseMetricOutcome = typeof ABUSE_METRIC_OUTCOMES[number]

export const ABUSE_METRIC_REASONS = [
  'none',
  'registration_disabled',
  'validation_failed',
  'duplicate_email',
  'rate_limited',
  'missing_token',
  'invalid_token',
  'provider_rejected',
  'provider_unavailable',
  'redis_unavailable',
  'daily_limit',
  'lifetime_limit',
  'inviter_ineligible',
  'inviter_suspended',
  'recipient_banned',
  'invite_relation_voided',
  'admin_void',
] as const
export type AbuseMetricReason = typeof ABUSE_METRIC_REASONS[number]

const ABUSE_METRIC_FLOW_SET = new Set<string>(ABUSE_METRIC_FLOWS)
const ABUSE_METRIC_OUTCOME_SET = new Set<string>(ABUSE_METRIC_OUTCOMES)
const ABUSE_METRIC_REASON_SET = new Set<string>(ABUSE_METRIC_REASONS)

export const abuseEventsTotal = new client.Counter({
  name: 'monexus_abuse_events_total',
  help: 'Registration abuse-protection outcomes using fixed low-cardinality labels',
  labelNames: ['flow', 'outcome', 'reason'] as const,
  registers: [registry],
})

export const abuseOperationDuration = new client.Histogram({
  name: 'monexus_abuse_operation_duration_seconds',
  help: 'Registration abuse-protection operation duration by fixed flow and outcome',
  labelNames: ['flow', 'outcome'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 3, 5],
  registers: [registry],
})

function assertAbuseMetricLabel(
  flow: string,
  outcome: string,
  reason: string,
): asserts flow is AbuseMetricFlow {
  if (
    !ABUSE_METRIC_FLOW_SET.has(flow)
    || !ABUSE_METRIC_OUTCOME_SET.has(outcome)
    || !ABUSE_METRIC_REASON_SET.has(reason)
  ) {
    throw new Error('abuse metric labels must use the fixed vocabulary')
  }
}

/**
 * The only supported counter write API. It validates all label values before
 * prom-client sees them, preventing future callers from smuggling identifiers
 * or provider text into the metrics registry.
 */
export function recordAbuseMetric(input: {
  flow: AbuseMetricFlow
  outcome: AbuseMetricOutcome
  reason?: AbuseMetricReason
}) {
  const reason = input.reason ?? 'none'
  assertAbuseMetricLabel(input.flow, input.outcome, reason)
  abuseEventsTotal.inc({ flow: input.flow, outcome: input.outcome, reason })
}

/** Record a fixed-label latency observation without allowing an arbitrary reason label. */
export function observeAbuseOperationDuration(
  input: { flow: AbuseMetricFlow; outcome: AbuseMetricOutcome },
  seconds: number,
) {
  assertAbuseMetricLabel(input.flow, input.outcome, 'none')
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error('abuse operation duration must be a non-negative finite number')
  }
  abuseOperationDuration.observe({ flow: input.flow, outcome: input.outcome }, seconds)
}

// --- FakaBridge (Xboard provision) ---

export const fakaProvisionTotal = new client.Counter({
  name: 'monexus_faka_provision_total',
  help: 'FakaBridge provision outcomes',
  labelNames: ['outcome'] as const, // succeeded | failed | retry_scheduled | skipped
  registers: [registry],
})

export const fakaRevokeTotal = new client.Counter({
  name: 'monexus_faka_revoke_total',
  help: 'FakaBridge revoke outcomes after refund',
  labelNames: ['outcome'] as const, // succeeded | failed | skipped
  registers: [registry],
})

export const fakaReconcileTotal = new client.Counter({
  name: 'monexus_faka_reconcile_total',
  help: 'FakaBridge reconcile actions',
  labelNames: ['action'] as const,
  registers: [registry],
})

export const fakaCapacityProbeTotal = new client.Counter({
  name: 'monexus_faka_capacity_probe_total',
  help: 'Xboard capacity precheck results',
  labelNames: ['source'] as const, // xboard | unavailable
  registers: [registry],
})

export const fakaTasksGauge = new client.Gauge({
  name: 'monexus_faka_tasks',
  help: 'Current FakaBridgeTask counts by status (polled by cron)',
  labelNames: ['status'] as const,
  registers: [registry],
})

export const fakaRevokePendingGauge = new client.Gauge({
  name: 'monexus_faka_revoke_pending',
  help: 'FakaBridge tasks waiting for Xboard revoke',
  registers: [registry],
})

// ===========================================================================
// SPEC-NOTIFY-RT-001 realtime notification metrics (spec 8.4).
// Labels are strictly bounded; never userId / orderId / IP / deeplink / title.
// ===========================================================================

/** 1 when the dedicated LISTEN connection is healthy, else 0. */
export const notificationRealtimeListenerUp = new client.Gauge({
  name: 'notification_realtime_listener_up',
  help: 'Dedicated PostgreSQL LISTEN listener health (1 = healthy)',
  registers: [registry],
})

/** Current number of local SSE connections. */
export const notificationRealtimeConnections = new client.Gauge({
  name: 'notification_realtime_connections',
  help: 'Current number of local SSE connections',
  registers: [registry],
})

/** Terminal outcome of each received NOTIFY message (probe_error is a probe result). */
export const notificationRealtimePgMessagesTotal = new client.Counter({
  name: 'notification_realtime_pg_messages_total',
  help: 'PostgreSQL NOTIFY messages by terminal outcome',
  labelNames: ['outcome'] as const, // routed|invalid|no_subscriber|not_found|query_error|overload|probe_error
  registers: [registry],
})

/** SSE frames written/dropped by event type. */
export const notificationRealtimeSseEventsTotal = new client.Counter({
  name: 'notification_realtime_sse_events_total',
  help: 'SSE events by event and write outcome',
  labelNames: ['event', 'outcome'] as const, // event: ready|notification|auth_expiring|degraded|heartbeat; outcome: sent|dropped
  registers: [registry],
})

/** SSE disconnect reasons. */
export const notificationRealtimeDisconnectsTotal = new client.Counter({
  name: 'notification_realtime_disconnects_total',
  help: 'SSE disconnects by reason',
  labelNames: ['reason'] as const, // client|token_expired|listener|shutdown|slow|write_error
  registers: [registry],
})

/** Connect rejections before headers. */
export const notificationRealtimeConnectionRejectionsTotal = new client.Counter({
  name: 'notification_realtime_connection_rejections_total',
  help: 'SSE connection rejections by reason',
  labelNames: ['reason'] as const, // rate|auth_expired|user_cap|ip_cap|global_cap|unavailable|draining
  registers: [registry],
})

/** Approximate createdAt -> local write latency. */
export const notificationRealtimeDeliveryLagSeconds = new client.Histogram({
  name: 'notification_realtime_delivery_lag_seconds',
  help: 'Notification createdAt to local SSE write latency',
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [registry],
})

// SPEC-VALUE-POLICY-P1-001. Labels are finite vocabularies only.

export const VALUE_POLICY_RESOLUTION_RESULTS = [
  'found',
  'disabled',
  'unavailable',
  'invalid',
  'multiple',
] as const
export type ValuePolicyResolutionResult = typeof VALUE_POLICY_RESOLUTION_RESULTS[number]

export const VALUE_POLICY_MODES = ['off', 'shadow', 'enforce'] as const
export type ValuePolicyModeLabel = typeof VALUE_POLICY_MODES[number]

export const valuePolicyResolutionTotal = new client.Counter({
  name: 'value_policy_resolution_total',
  help: 'Value policy resolution outcomes by result and mode',
  labelNames: ['result', 'mode'] as const,
  registers: [registry],
})

export const valuePolicyChangedTotal = new client.Counter({
  name: 'value_policy_changed_total',
  help: 'Order confirmations rejected because the value policy changed',
  registers: [registry],
})

export const orderPricingSnapshotCreatedTotal = new client.Counter({
  name: 'order_pricing_snapshot_created_total',
  help: 'Order pricing snapshots created inside the order transaction',
  registers: [registry],
})

export const orderPricingSnapshotFailureTotal = new client.Counter({
  name: 'order_pricing_snapshot_failure_total',
  help: 'Failed attempts to persist an order pricing snapshot',
  registers: [registry],
})

export const orderValuePolicyEnabledCommittedTotal = new client.Counter({
  name: 'order_value_policy_enabled_committed_total',
  help: 'Orders whose creating transaction committed while POINT_VALUE_POLICY_MODE was shadow or enforce',
  registers: [registry],
})

export const valuePolicyMissingSnapshotOrders = new client.Gauge({
  name: 'value_policy_missing_snapshot_orders',
  help: 'Enabled-window orders missing a pricing snapshot as of the last read-only audit',
  registers: [registry],
})

// ===========================================================================
// lib/leasedCron: one series per cron name (bounded, defined in code).
// MoNexusCronStale alerts on last success older than 3 intervals.
// ===========================================================================

export const cronRunsTotal = new client.Counter({
  name: 'monexus_cron_runs_total',
  help: 'Leased cron ticks by outcome (skipped = lease not acquired)',
  labelNames: ['job', 'outcome'] as const, // outcome: success | failure | skipped
  registers: [registry],
})

export const cronLastSuccessTimestamp = new client.Gauge({
  name: 'monexus_cron_last_success_timestamp_seconds',
  help: 'Unix time of the last successful leased cron tick (process start until the first success)',
  labelNames: ['job'] as const,
  registers: [registry],
})

export const cronIntervalSeconds = new client.Gauge({
  name: 'monexus_cron_interval_seconds',
  help: 'Configured interval of a leased cron',
  labelNames: ['job'] as const,
  registers: [registry],
})

// ===========================================================================
// Auth network risk-control snapshots: strictly finite enum labels only.
// Never pass IP, User-Agent, userId, or sessionId into any Prometheus label.
// ===========================================================================

export const authNetworkSnapshotsTotal = new client.Counter({
  name: 'monexus_auth_network_snapshots_total',
  help: 'Auth network snapshot capture attempts by source and outcome',
  labelNames: ['source', 'outcome'] as const,
  registers: [registry],
})

export const authNetworkDecryptFailuresTotal = new client.Counter({
  name: 'monexus_auth_network_decrypt_failures_total',
  help: 'Failed auth network snapshot decryptions by bounded reason',
  labelNames: ['reason'] as const,
  registers: [registry],
})

export const authNetworkExpiredDeletedTotal = new client.Counter({
  name: 'monexus_auth_network_expired_deleted_total',
  help: 'Total expired auth network snapshots purged by retention cron',
  registers: [registry],
})

export const authNetworkOldestExpiredAgeSeconds = new client.Gauge({
  name: 'monexus_auth_network_oldest_expired_age_seconds',
  help: 'Age in seconds of the oldest remaining expired auth network snapshot (0 when none)',
  registers: [registry],
})

export const authNetworkGeoTotal = new client.Counter({
  name: 'monexus_auth_network_geo_total',
  help: 'Auth network snapshot geo/ASN availability on capture',
  labelNames: ['availability'] as const,
  registers: [registry],
})

export const adminNetworkAccessTotal = new client.Counter({
  name: 'monexus_admin_network_access_total',
  help: 'Admin on-demand network detail accesses by target type and outcome',
  labelNames: ['target', 'outcome'] as const,
  registers: [registry],
})

// ===========================================================================
// Paid pre-sales & after-sales customer service (add-paid-customer-service-v1):
// Strictly bounded finite enum labels only — never include merchantId/userId/text.
// ===========================================================================

export const csAiTasksTotal = new client.Counter({
  name: 'monexus_cs_ai_tasks_total',
  help: 'Customer service AI task transitions by channel and bounded outcome',
  labelNames: ['channel', 'outcome'] as const,
  registers: [registry],
})

export const csPreSalesEventsTotal = new client.Counter({
  name: 'monexus_cs_presales_events_total',
  help: 'Pre-sales conversation lifecycle and write events by event and outcome',
  labelNames: ['event', 'outcome'] as const,
  registers: [registry],
})

export const csSupportEventsTotal = new client.Counter({
  name: 'monexus_cs_support_events_total',
  help: 'After-sales support reception/handoff events by event and outcome',
  labelNames: ['event', 'outcome'] as const,
  registers: [registry],
})

export const csReceptionClaimTimeoutsTotal = new client.Counter({
  name: 'monexus_cs_reception_claim_timeouts_total',
  help: 'Human reception claims released due to idle timeout by channel',
  labelNames: ['channel'] as const,
  registers: [registry],
})

export const csPreSalesGraceClosedTotal = new client.Counter({
  name: 'monexus_cs_presales_grace_closed_total',
  help: 'Pre-sales conversations closed after the 7-day grace window',
  registers: [registry],
})

export const csSyncSignalsTotal = new client.Counter({
  name: 'monexus_cs_sync_signals_total',
  help: 'Customer service cs.sync realtime signals emitted by scope and trigger',
  labelNames: ['scope', 'trigger'] as const,
  registers: [registry],
})

export const csEntitlementLifecycleTotal = new client.Counter({
  name: 'monexus_cs_entitlement_lifecycle_total',
  help: 'Customer service entitlement lifecycle per-merchant batch outcomes',
  labelNames: ['outcome'] as const,
  registers: [registry],
})

// add-paid-customer-service-v1 (M3b): queue & worker low-cardinality observability metrics.
export const csAiQueueBacklog = new client.Gauge({
  name: 'monexus_cs_ai_queue_backlog',
  help: 'Current customer service AI task queue backlog by channel and active state',
  labelNames: ['channel', 'state'] as const,
  registers: [registry],
})

export const csAiQueueOldestDueAgeSeconds = new client.Gauge({
  name: 'monexus_cs_ai_queue_oldest_due_age_seconds',
  help: 'Age in seconds of the oldest due pending customer service AI task by channel (0 when none)',
  labelNames: ['channel'] as const,
  registers: [registry],
})

export const csAiQueueSnapshotTimestampSeconds = new client.Gauge({
  name: 'monexus_cs_ai_queue_snapshot_timestamp_seconds',
  help: 'Unix timestamp of the last successful customer service AI queue snapshot refresh on this instance',
  registers: [registry],
})

export const csAiWorkerExpected = new client.Gauge({
  name: 'monexus_cs_ai_worker_expected',
  help: '1 when customer service AI is enabled and outbound is not hard-disabled (worker replicas expected), else 0',
  registers: [registry],
})

export const csAiWorkerHeartbeatTimestampSeconds = new client.Gauge({
  name: 'monexus_cs_ai_worker_heartbeat_timestamp_seconds',
  help: 'Unix timestamp of the last active PROCESS_ROLE=worker poll heartbeat',
  registers: [registry],
})

export const csAiQueueWaitSeconds = new client.Histogram({
  name: 'monexus_cs_ai_queue_wait_seconds',
  help: 'Seconds between CustomerServiceAiTask.scheduledRunAt and claim timestamp',
  labelNames: ['channel'] as const,
  buckets: [0.1, 0.5, 1, 2, 5, 10, 20, 30, 60, 120],
  registers: [registry],
})

export const csAiWorkerInflight = new client.Gauge({
  name: 'monexus_cs_ai_worker_inflight',
  help: 'Current in-flight customer service AI tasks inside this worker process',
  registers: [registry],
})

// ===========================================================================
// Multi-CS P2 Redis presence & shop status sync metrics (bounded labels only).
// ===========================================================================

export const csPresenceEventsTotal = new client.Counter({
  name: 'monexus_cs_presence_events_total',
  help: 'Multi-CS Redis presence operations by bounded event and outcome',
  labelNames: ['event', 'outcome'] as const,
  registers: [registry],
})

export const csPresenceSyncTotal = new client.Counter({
  name: 'monexus_cs_presence_sync_total',
  help: 'Multi-CS presence-driven cs.sync fan-out outcomes by scope, trigger, and outcome',
  labelNames: ['scope', 'trigger', 'outcome'] as const,
  registers: [registry],
})

export const csPresenceActiveShops = new client.Gauge({
  name: 'monexus_cs_presence_active_shops',
  help: 'Current number of shops tracked in the CS presence active_shops scan index',
  registers: [registry],
})

export const csPresenceSweepOldestOverdueSeconds = new client.Gauge({
  name: 'monexus_cs_presence_sweep_oldest_overdue_seconds',
  help: 'Age in seconds of the oldest overdue shop in the CS presence scan index (0 when none)',
  registers: [registry],
})

// ===========================================================================
// Two-phase registration async mail worker metrics (strictly bounded labels).
// ===========================================================================

export const registrationMailJobsTotal = new client.Counter({
  name: 'monexus_registration_mail_jobs_total',
  help: 'Registration confirmation/notice mail worker job outcomes',
  labelNames: ['outcome'] as const, // delivered | suppressed | retry | failed
  registers: [registry],
})

export const registrationMailWorkerInflight = new client.Gauge({
  name: 'monexus_registration_mail_worker_inflight',
  help: 'Current in-flight registration mail jobs in this process',
  registers: [registry],
})

export const registrationMailBacklog = new client.Gauge({
  name: 'monexus_registration_mail_backlog',
  help: 'Current count of due pending/reclaimable registration mail jobs',
  registers: [registry],
})
