import type { FulfillmentCatalog } from './fulfillmentCatalog.js'
import type { Offer, Prisma } from '@prisma/client'
import type { StructuredDeliveryContent } from '../lib/deliveryFields.js'
import type { PurchaseFormField } from '../lib/purchaseForm.js'

type Tx = Prisma.TransactionClient

/**
 * Provider-specific purchase input (account choice, target version, ...).
 * Validated only by the provider bound to the server-side Offer; a client can
 * never pick the executor by sending another provider's input.
 */
export type ExtensionInput = Record<string, unknown>

export type CheckoutPreviewExtension = {
  unpurchasableReason?: string
  /** Extra preview fields merged into the checkout preview response. */
  fields?: Record<string, unknown>
}

/**
 * Purchase steps owned by a provider. The order core keeps price, stock,
 * points, idempotency and Offer/Product locks; it calls these at fixed points.
 */
export interface CheckoutExtension<Prepared = unknown, Target = unknown> {
  /** Read-only preview additions; no locks, no writes. */
  preview?(input: { userId: number; offer: Offer; extensionInput: ExtensionInput; purchaseForm: PurchaseFormField[] }): Promise<CheckoutPreviewExtension>
  /** Purchase-form fields the buyer actually answers for this offer. */
  formFields?(offer: Offer, fields: PurchaseFormField[]): PurchaseFormField[]
  /** Outside any transaction: remote eligibility, ownership proofs, capacity. Throw HttpError to reject. */
  prepare(input: {
    userId: number
    offer: Offer
    purchaseForm: PurchaseFormField[]
    formAnswers?: Record<string, string>
    extensionInput: ExtensionInput
    idempotencyKey?: string
    expectedHttpFulfillmentRevisionId?: string
    renewalOfOrderId?: number
  }): Promise<Prepared>
  /**
   * In the order transaction, before any debit: re-validate local state and
   * return the frozen target. Local reads only; never call the network here.
   */
  validateInTx(tx: Tx, input: {
    userId: number
    offer: Offer
    prepared: Prepared
    purchaseFormAnswers: Record<string, string> | null
    purchaseForm: PurchaseFormField[]
    formAnswers?: Record<string, string>
  }): Promise<Target>
  /**
   * In the order transaction after the Order row exists: lock and re-check the
   * Offer binding, then insert the durable task. Returns a post-commit kick.
   */
  createTaskInTx(tx: Tx, input: { orderId: number; offer: Offer; target: Target }): Promise<() => void>
}

/**
 * Whether an unfinished order can be cancelled now, decided before any refund:
 * - `safe_to_finalize`: nothing was dispatched and further dispatch is now
 *   blocked in this transaction (or durable proof of no effect exists).
 * - `reconcile_required`: work may have been dispatched; the cancel intent and
 *   a follow-up query/cancel are recorded, the result is not known yet.
 * - `already_executed`: the effect happened; this is after-sales, not a cancel.
 * - `unsupported`: no reliable answer (no query/cancel capability, missing
 *   provider); never refund automatically.
 */
export type CancellationAssessment = 'safe_to_finalize' | 'reconcile_required' | 'already_executed' | 'unsupported'

export type FulfillmentDiagnostics = {
  id: number
  status: string
  attempts: number
  cancelRequested: boolean
  leaseUntil: Date | null
  revokeStatus?: string | null
  revokedAt?: Date | null
}

/**
 * Plugs an external fulfillment system into the order core. Core owns order
 * status, points and settlement; a provider owns its task tables, remote
 * protocol and evidence, and never writes points or settlement itself (it uses
 * `modules/fulfillment/apply.ts`).
 *
 * Order hooks are routed to persisted owners. Trusted in-process providers are registered by the composition
 * root or by the optional fulfillment loader.
 */
export interface FulfillmentProvider {
  /** Stable id; equals `Offer.externalIntegration` for offers it fulfills. */
  readonly id: string
  /** Operator-facing name shown in admin product forms. */
  readonly label: string
  readonly jobAdapter?: ExternalFulfillmentAdapter
  /**
   * Inside the transaction that refunds the order; Order is already locked
   * (lock order: Order → provider task). Cancel undispatched work or queue a
   * remote cancellation; never assume a timeout means nothing happened.
   */
  onOrderRefundedInTx(tx: Tx, orderId: number): Promise<void>
  /**
   * Optional hook invoked inside the terminal failed_without_effect / cancelled_before_effect
   * observation transaction (after any automatic undelivered refund) so providers can release
   * first-provisioning reservations or reopen deferred eligibility checks.
   */
  onUndeliveredRefundInTx?(tx: Tx, orderId: number): Promise<void>
  /** After the refund commits: kick any remote cancellation queued above. */
  afterOrderRefunded?(orderId: number): Promise<void>
  /** Return the reason a closed order cannot be refunded, or null if safe. Local evidence only. */
  closedOrderRefundBlocker?(tx: Tx, orderId: number): Promise<string | null>
  /** Read-only diagnostics for providers with a separate task model. */
  orderDiagnostics?(tx: Tx, orderId: number): Promise<FulfillmentDiagnostics | null>
  catalog?: FulfillmentCatalog
  operatorReviewWhere?: Prisma.OrderWhereInput
  orderBacklog?: ReadonlyArray<{ state: string; where: Prisma.OrderWhereInput }>
  countOpenOfferTasks?(tx: Tx, offerIds: number[]): Promise<number>
  /**
   * Before the core decides to cancel an unfinished order, inside its
   * transaction with the Order locked. Local reads/writes only, never network.
   * Return null when this provider owns no work for the order. A provider that
   * does own work but omits this hook makes the core answer `unsupported`.
   */
  assessCancellationInTx?(tx: Tx, orderId: number): Promise<CancellationAssessment | null>
  /** After the assessing transaction commits: kick any query/cancel it queued. */
  afterCancellationAssessed?(orderId: number): Promise<void>
  /** Transactional hook for transitions of orders owned by this provider. */
  onOrderStatusChangedInTx?(tx: Tx, orderId: number, toStatus: string): Promise<void>
  /** Transactional subscription for transitions of any order. */
  onAnyOrderStatusChangedInTx?(tx: Tx, orderId: number, toStatus: string): Promise<void>
  /** Present when Offers may name this provider in `externalIntegration`. */
  checkout?: CheckoutExtension
  /** Whether the buyer-visible order still waits for this provider (idempotent replay). */
  isProvisionPending?(orderId: number): Promise<boolean>
  /**
   * Optional in-transaction delivery preparation hook called by the common
   * delivery entry (`modules/fulfillment/apply.ts`) under the Order lock before
   * transitioning the order to `delivered`. Covers both automatic job
   * writeback and operator manual confirmation (`fulfillmentReview`).
   * Must perform local DB work only (never network, never wallet writes).
   */
  prepareDeliveryInTx?(
    tx: Tx,
    input: {
      orderId: number
      operationKey: string
      sku: string
      inputSnapshot: Record<string, unknown>
      evidence: Record<string, unknown>
    }
  ): Promise<{ expiresAtOverride?: Date | null }>
  /**
   * When true, this provider owns aggregated expiry reminders across orders and
   * generic per-order subscription reminder emails should skip its orders.
   */
  readonly ownsExpiryReminders?: boolean
  /** Optional post-commit hook fired after an automatic delivery commits. */
  afterOrderDelivered?(orderId: number): Promise<void> | void
  startBackgroundJobs?(): void
  /** Stop producing work; resolves once in-flight jobs finish (awaited before DB shutdown). */
  stopBackgroundJobs?(): void | Promise<void>
}

/**
 * What a provider observed about one remote operation. A timeout, transport
 * error or "not found" is never proof that nothing happened remotely: only the
 * two `*_effect` kinds let the core refund held points.
 */
export type RemoteObservation =
  | {
      kind: 'succeeded'
      delivery: {
        content: string
        structuredContent?: StructuredDeliveryContent | null
        /** Omit to use the Offer's validity projection; null = never expires. */
        expiresAt?: Date | null
      }
      /** Non-secret proof kept on the job (remote ids, timestamps). */
      evidence?: Record<string, unknown>
    }
  | { kind: 'processing'; retryAfterMs?: number }
  | { kind: 'unknown'; code: string; needsReconcile?: boolean }
  | { kind: 'not_found' }
  /** The provider guarantees the effect neither happened nor can happen later. */
  | { kind: 'failed_without_effect'; code: string; evidence?: Record<string, unknown> }
  /** A durable remote cancellation blocks any later execution. */
  | { kind: 'cancelled_before_effect'; evidence?: Record<string, unknown> }

/** Frozen at order time; retries never change any field. */
export type FulfillmentCommand = {
  providerId: string
  /** Stable idempotency key; the same key must never perform the effect twice. */
  operationKey: string
  orderId: number
  sku: string
  input: Record<string, unknown>
}

/**
 * The minimal adapter for a provider that uses the core job engine
 * (`modules/fulfillment/jobProvider.ts`): durable job, lease, retry, reconcile,
 * refund coordination and result application come from the core.
 */
export interface ExternalFulfillmentAdapter {
  readonly id: string
  readonly label: string
  /** False blocks new purchases; existing jobs keep converging. */
  isConfigured(): boolean
  /**
   * Outside any transaction, before the order: validate provider input and the
   * buyer, return the input frozen on the job.
   */
  prepare?(input: { userId: number; offer: Offer; extensionInput: ExtensionInput }): Promise<Record<string, unknown>>
  execute(command: FulfillmentCommand): Promise<RemoteObservation>
  query(command: FulfillmentCommand): Promise<RemoteObservation>
  /** Durably block the operation if it has not run. Omit when the remote cannot guarantee that. */
  cancel?(command: FulfillmentCommand): Promise<RemoteObservation>
}
