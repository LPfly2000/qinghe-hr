// Keep one connection per visible app, independent of the current page.
// Data is always fetched through the normal API client and session context.
import { useCallback, useEffect, useRef } from 'react'

export function useLive(enabled, check, interval = 30000) {
  const latest = useRef(check)
  const schedule = useRef()
  latest.current = check
  useEffect(() => {
    if (!enabled) return
    let feed,
      queued,
      polling,
      stopped = false
    let inFlight = false,
      again = false
    async function run() {
      if (stopped || document.hidden) return
      if (inFlight) {
        again = true
        return
      }
      inFlight = true
      try {
        await latest.current()
      } finally {
        inFlight = false
        if (again) {
          again = false
          request()
        }
      }
    }
    function request() {
      if (stopped || document.hidden || queued) return
      queued = setTimeout(() => {
        queued = null
        void run()
      }, 120)
    }
    function disconnect() {
      feed?.close()
      feed = null
      clearInterval(polling)
      clearTimeout(queued)
      queued = null
    }
    function connect() {
      if (document.hidden || stopped) {
        disconnect()
        return
      }
      if (!feed && 'EventSource' in window && navigator.onLine) {
        feed = new EventSource('/api/live')
        feed.addEventListener('trial-ended', () => {
          disconnect()
          window.dispatchEvent(new Event('qh-trial-ended'))
        })
        feed.onmessage = request
        feed.onerror = request
      }
      clearInterval(polling)
      polling = setInterval(request, interval)
    }
    function resume() {
      connect()
      request()
    }
    function networkLoss() {
      disconnect()
      request()
    }
    schedule.current = request
    connect()
    if (!feed) request()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pagehide', disconnect)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', networkLoss)
    return () => {
      stopped = true
      schedule.current = null
      disconnect()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pagehide', disconnect)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', networkLoss)
    }
  }, [enabled, interval])
  // A fetch started before an SSE invalidation can complete with an older
  // snapshot. Schedule one follow-up through the same deduplicating queue.
  return useCallback(() => schedule.current?.(), [])
}
