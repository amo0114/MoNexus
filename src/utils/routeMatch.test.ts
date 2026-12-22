import { describe, expect, it } from 'vitest'
import { isConversationRoute, isPreSalesRoute } from './routeMatch'

describe('isPreSalesRoute', () => {
  it('matches strictly /pre-sales/new and /pre-sales/:conversationNo without widening to /support/*', () => {
    expect(isPreSalesRoute('/pre-sales/new')).toBe(true)
    expect(isPreSalesRoute('/pre-sales/MNPS20261222-001')).toBe(true)
    expect(isPreSalesRoute('/pre-sales/MNPS20261222-001/')).toBe(true)

    expect(isPreSalesRoute('/pre-sales')).toBe(false)
    expect(isPreSalesRoute('/support')).toBe(false)
    expect(isPreSalesRoute('/support/new')).toBe(false)
    expect(isPreSalesRoute('/support/TK-123')).toBe(false)
    expect(isPreSalesRoute('/merchant-support')).toBe(false)
    expect(isPreSalesRoute('/product/42')).toBe(false)

    // Existing conversation predicate still covers both support & pre-sales routes.
    expect(isConversationRoute('/pre-sales/new')).toBe(true)
    expect(isConversationRoute('/support/TK-123')).toBe(true)
  })
})
