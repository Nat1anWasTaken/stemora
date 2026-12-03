import { useEffect } from "react"

/** Keeps the screen on while the calling view is open (re-taken when the page comes back; browsers drop it when hidden). */
export function useWakeLock() {
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null
    let live = true
    const take = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }
        if (document.visibilityState === "visible" && nav.wakeLock) {
          const l = await nav.wakeLock.request("screen")
          if (live) lock = l
          else void l.release()
        }
      } catch {
        /* not allowed (battery saver, unsupported): the screen may sleep */
      }
    }
    void take()
    document.addEventListener("visibilitychange", take)
    return () => {
      live = false
      document.removeEventListener("visibilitychange", take)
      void lock?.release().catch(() => {})
    }
  }, [])
}
