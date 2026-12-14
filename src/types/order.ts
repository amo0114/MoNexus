/** Provider input uses the same primitive transport values as the server contract. */
export type FulfillmentInput = Record<string, string | number | boolean>

export interface OrderStatusEvent {
  id?: number | null
  actorRole: 'user' | 'merchant' | 'admin' | 'system'
  fromStatus: string | null
  toStatus: string
  action: string
  publicNote: string | null
  createdAt: string | null
}

export interface UserOrderListItem {
  id: number
  /** Business order number (governance-v1); null/absent during migration → show #id. */
  orderNo?: string | null
  price: number
  status: string
  deliveryMode: string
  createdAt: string
  holdingPoints?: number | null
  /** 购买的规格快照(P4a);单 SKU 商品为「默认规格」。 */
  offerId?: number | null
  offerNameSnapshot?: string | null
  merchant: null | { id: number; name: string }
  product: {
    id: number
    name: string
    type: string
    icon: string
    imageUrl: string | null
    deliveryMode: string
  }
  delivery: null | {
    status: string
    publicNote?: string | null
    deliveredAt?: string | null
    /** P6a：订阅到期时刻;null/缺省 = 永久。 */
    expiresAt?: string | null
  }
  /** P6a：列表行的订阅到期时刻投影;null/缺省 = 永久。 */
  expiresAt?: string | null
  /** P6c：预约日期（YYYY-MM-DD，来自 date 表单答案的投影）;null/缺省 = 非预约单。 */
  bookingDate?: string | null
  /** 评价系统 v2：订单列表直接透出的评价资格与状态摘要。 */
  canReview?: boolean
  reviewStatus?: import('../domain/reviews').OrderReviewStatus
  reviewSummary?: import('../domain/reviews').OrderReviewSummary | null
}

export interface UserOrderDetail extends Omit<UserOrderListItem, 'delivery'> {
  delivery: null | {
    status: string
    /** P6a：订阅过期后遮蔽,返回 null。 */
    content: string | null
    contentType?: string
    /** P6a：订阅到期时刻;null/缺省 = 永久。 */
    expiresAt?: string | null
    /** P6a：已过期(服务端裁决,前端不自行推算)。 */
    expired?: boolean
    /** P6a：true = 文本/结构化内容已遮蔽(续费生成新订单,本单遮蔽不恢复)。 */
    contentMasked?: boolean
    /** P4b：结构化交付快照(fields + values);null/缺省 = 纯文本交付。 */
    structuredContent?: import('./merchant').StructuredDeliveryContent | null
    /** P5：文件交付元数据(contentType='file' 时);下载走发放端点。 */
    file?: { fileName: string; size: number; status: string } | null
    publicNote?: string | null
    deliveredAt?: string | null
  }
  timeline: OrderStatusEvent[]
  holdingPoints?: number | null
  fulfillmentDeadline?: string | null
  /** 商家接单期限；null = 旧单或自动开通订单（不支持买家直接取消）。 */
  acceptBy?: string | null
  /** 取消已提交但需核对远端时的时间；此时积分仍冻结。 */
  cancelRequestedAt?: string | null
  resolutionReason?: string | null
  /** 争议中：商家须在此前提交补救方案。 */
  disputeRespondBy?: string | null
  /** 商家补救方案；买家须在 remedyRespondBy 前接受或拒绝，逾期视为接受。 */
  remedyNote?: string | null
  remedyProposedAt?: string | null
  remedyRespondBy?: string | null
  /** 已提交平台裁决。 */
  disputeEscalatedAt?: string | null
  /** 验收期限：到期未确认收货将自动完成订单并结算给商家。 */
  acceptanceBy?: string | null
  review?: import('../domain/reviews').BuyerReview | null
  canReview?: boolean
  reviewStatus?: import('../domain/reviews').OrderReviewStatus
  /** 已有未退款的续费单——续费入口应隐藏，指引买家到最新订单操作。 */
  hasActiveRenewal?: boolean
  /** Points by source that paid this order; refunds return to the same sources. */
  paymentComposition?: Partial<Record<'recharge' | 'reward' | 'merchant_settlement' | 'admin_adjustment' | 'legacy_unknown', number>> | null
  /** Dual-bucket checkout deduction snapshot (order creation time). */
  checkinCapBpsSnapshot?: number | null
  checkinPointsUsed?: number | null
  generalPointsUsed?: number | null
  /** 购买前填写信息：下单时的字段定义与答案快照（仅本人订单详情可见）。 */
  purchaseFormSnapshot?: Array<{ key: string; label: string; type: string }> | null
  purchaseFormAnswers?: Record<string, string> | null
  /** P7b：自动开通处理中(pending 任务折叠为布尔;成功=已交付,降级=普通人工态)。 */
  provisionPending?: boolean
}
