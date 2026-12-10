import { atom, readonlyType } from 'nanostores'

import type { HermesApiRequest } from '@/global'

const PATH = '/api/webapp/build'
const POLL_MS = 30_000
/** Two mismatches in a row, so one stale answer mid-deploy cannot reload a live tab. */
const STRIKES_REQUIRED = 2
/** Never reload for the same target twice inside this window: a lying server or a proxy
 *  that rewrites the entry href must not turn the guard into a reload loop. */
const LOOP_GUARD_MS = 90_000
const LOOP_GUARD_KEY = 'hermes:webapp:bundle-reload'
const ENTRY_ASSET_RE = /type="module"[^>]*src="[^"]*?assets\/([A-Za-z0-9_.-]+\.js)"/

type Api = <T>(request: HermesApiRequest) => Promise<T>
type ReloadResult = 'reloading' | 'unsafe' | 'cooldown' | 'unavailable'

interface BuildStatus {
  loaded: string
  published: string | null
  checked: boolean
  updateAvailable: boolean
  reload: () => ReloadResult
}

const buildStatus = atom<BuildStatus | null>(null)
export const $webappBuildStatus = readonlyType(buildStatus)

/** The hashed entry module this document loaded, or null on the dev server (`/src/entry.ts`). */
export function loadedEntryAsset(doc: Document = document): string | null {
  const script = doc.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/"]')

  if (!script) {
    return null
  }

  const src = script.getAttribute('src') ?? ''

  // Compare basenames only: the served document may carry a base path (`/webapp/assets/...`)
  // that a reverse proxy adds or strips, while the hash is what names the build.
  return src.split('?')[0].split('#')[0].split('/').pop() || null
}

export interface BundleFreshnessBridge {
  stop: () => void
}

export interface BundleFreshnessOptions {
  /** The SPA document's own URL, read when the backend has no build route yet. */
  indexPath?: string
  autoReload?: boolean
  canReload?: () => boolean
  reload?: () => void
  storage?: Storage
}

/**
 * Detect when the server starts serving a different bundle than this tab loaded.
 *
 * An installed Webapp on a phone is backgrounded, not reloaded: it can keep running a
 * bundle from hours ago, so a shipped fix looks inert on the device while the same build
 * behaves on the desktop. Polling the served build (plus focus and visibility, which is
 * exactly when a phone comes back) closes that gap without asking the user for a hard reload.
 *
 * The renderer reports its loaded module and viewport with the poll. Whether that
 * report is recorded depends on the gateway version; the build UI works without logging.
 */
export function createBundleFreshness(api: Api, options: BundleFreshnessOptions = {}): BundleFreshnessBridge {
  const mine = loadedEntryAsset()

  if (!mine) {
    return { stop: () => undefined }
  }

  const indexPath = options.indexPath ?? '/webapp/'
  const reload = options.reload ?? (() => window.location.reload())
  const storage = options.storage ?? safeSessionStorage()
  let strikes = 0
  let lastCandidate: null | string = null
  let checking = false
  let stopped = false

  const reloadAllowed = () => {
    if (!storage) {
      return true
    }

    try {
      const last = JSON.parse(storage.getItem(LOOP_GUARD_KEY) ?? 'null') as { at?: number; asset?: string } | null

      return !(last?.asset === mine && Date.now() - (last.at ?? 0) < LOOP_GUARD_MS)
    } catch {
      return true
    }
  }

  const rememberReload = () => {
    try {
      storage?.setItem(LOOP_GUARD_KEY, JSON.stringify({ asset: mine, at: Date.now() }))
    } catch {
      // Storage that refuses writes only costs us the loop guard.
    }
  }

  const requestReload = (): ReloadResult => {
    if (stopped || strikes < STRIKES_REQUIRED) {
      return 'unavailable'
    }
    if (options.canReload?.() === false) {
      return 'unsafe'
    }
    if (!reloadAllowed()) {
      return 'cooldown'
    }
    stop()
    rememberReload()
    reload()
    return 'reloading'
  }

  const showStatus = (published: string | null, checked: boolean) => {
    buildStatus.set({ checked, loaded: mine, published, reload: requestReload, updateAvailable: strikes >= STRIKES_REQUIRED })
  }

  const report = () => {
    const overlays = Array.from(document.querySelectorAll('[data-narrow-overlay]'))
      .map(node => node.getAttribute('data-narrow-overlay') ?? '')
      .filter(Boolean)
      .join(',')

    return [
      `loaded=${encodeURIComponent(mine)}`,
      `vw=${Math.round(window.innerWidth)}`,
      `narrow=${window.matchMedia?.('(max-width: 639.98px)').matches ? 1 : 0}`,
      `ov=${encodeURIComponent(overlays)}`
    ].join('&')
  }

  const check = async () => {
    if (stopped || checking || document.visibilityState !== 'visible') {
      return
    }

    checking = true
    const served = await readServedAsset(api, indexPath, report()).finally(() => { checking = false })

    if (stopped || document.visibilityState !== 'visible') {
      return
    }

    strikes = !served || served === mine ? 0 : lastCandidate === served ? strikes + 1 : 1
    lastCandidate = served
    showStatus(served, true)

    if (options.autoReload !== false) {
      requestReload()
    }
  }

  const timer = window.setInterval(() => void check(), POLL_MS)
  const kick = () => void check()

  window.addEventListener('focus', kick)
  document.addEventListener('visibilitychange', kick)
  const stop = () => {
    stopped = true
    window.clearInterval(timer)
    window.removeEventListener('focus', kick)
    document.removeEventListener('visibilitychange', kick)
    if (buildStatus.get()?.reload === requestReload) {
      buildStatus.set(null)
    }
  }
  showStatus(null, false)
  kick()

  return { stop }
}

/** The entry module the server serves now: the JSON build route when this backend has it,
 *  otherwise the SPA document itself. Both carry the build report for the gateway log. */
async function readServedAsset(api: Api, indexPath: string, report: string): Promise<string | null> {
  try {
    const result = await api<{ asset?: string | null }>({ path: `${PATH}?${report}`, timeoutMs: 8_000 })

    if (result?.asset) {
      return result.asset
    }
  } catch {
    // An older backend has no build route; the document still names its bundle.
  }

  try {
    const response = await fetch(`${indexPath}${indexPath.includes('?') ? '&' : '?'}${report}`, {
      cache: 'no-store',
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(8_000)
    })

    if (!response.ok) {
      return null
    }

    return ENTRY_ASSET_RE.exec(await response.text())?.[1] ?? null
  } catch {
    return null
  }
}

function safeSessionStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}
