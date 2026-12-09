import { useEffect, useState } from 'react'
import { isBrowserOnline } from '../lib/chunkRecovery'

export function useOnlineStatus(onReconnect?: () => void): boolean {
  const [online, setOnline] = useState<boolean>(() => isBrowserOnline())

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true)
      onReconnect?.()
    }
    const handleOffline = () => {
      setOnline(false)
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [onReconnect])

  return online
}
