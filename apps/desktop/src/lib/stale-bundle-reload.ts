/**
 * Recover a tab whose bundle was replaced underneath it.
 *
 * A rebuild keeps ONE previous generation's lazy chunks (see
 * `keepPreviousGeneration` in scripts/build/webapp.mjs); a tab left open across
 * two rebuilds asks for a chunk that no longer exists and the dynamic import
 * rejects. Vite reports that as `vite:preloadError`. The fix is a fresh
 * `index.html`, so reload — once. A second failure inside the window means the
 * chunk is genuinely missing (not merely stale), and reloading again would only
 * loop, so the error is left to surface normally.
 */

const KEY = 'hermes.stale-bundle-reload'
const WINDOW_MS = 30_000

interface ReloadDeps {
  now?: () => number
  reload?: () => void
  storage?: Pick<Storage, 'getItem' | 'setItem'>
}

/** True when a reload was triggered. */
export function reloadForStaleBundle({
  now = Date.now,
  reload = () => window.location.reload(),
  storage = window.sessionStorage
}: ReloadDeps = {}): boolean {
  const last = Number(storage.getItem(KEY))

  if (Number.isFinite(last) && last > 0 && now() - last < WINDOW_MS) {
    return false
  }

  storage.setItem(KEY, String(now()))
  reload()

  return true
}

export function installStaleBundleReload(): () => void {
  const onError = () => {
    try {
      reloadForStaleBundle()
    } catch {
      // sessionStorage can throw (private mode, quota) — never mask the real error.
    }
  }

  window.addEventListener('vite:preloadError', onError)

  return () => window.removeEventListener('vite:preloadError', onError)
}
