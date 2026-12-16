import { useEffect, useRef, useState } from 'react'
import { recordDisplayedProduct, warmHistoryContext } from '../api/browsingHistory'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'

export function useBrowsingHistoryEntry(sessionKey: string | null, eligible: boolean) {
  const [enabledScope, setEnabledScope] = useState<string | null>(null)
  useEffect(() => {
    if (!sessionKey || !eligible) return
    let active = true
    void warmHistoryContext(sessionKey).then(enabled => {
      if (active) setEnabledScope(enabled ? sessionKey : null)
    })
    return () => { active = false }
  }, [sessionKey, eligible])
  return Boolean(eligible && sessionKey && enabledScope === sessionKey)
}

export function useRecordBrowsingHistory(productId: number | undefined, sessionKey: string | null, eligible: boolean) {
  const recorded = useRef(false)
  useEffect(() => {
    if (sessionKey && eligible) void warmHistoryContext(sessionKey)
  }, [sessionKey, eligible])
  useEffect(() => {
    if (!productId || !sessionKey || !eligible) return
    function maybeRecord() {
      if (!productId || !sessionKey || recorded.current || document.visibilityState === 'hidden' ||
          sessionKey !== getAuthSessionScopeKey(useAuthStore.getState())) return
      recorded.current = true
      recordDisplayedProduct(sessionKey, productId)
    }
    // Effect runs on the detail branch's committed DOM, never on fetching a
    // response, warming a link or prefetching. Hidden tabs wait for a real visit.
    maybeRecord()
    document.addEventListener('visibilitychange', maybeRecord)
    return () => document.removeEventListener('visibilitychange', maybeRecord)
  }, [productId, sessionKey, eligible])
}
