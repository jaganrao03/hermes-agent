import { notificationWorker } from './browser-notifications'
import { browserBootstrap } from './browser-transport'

const PLUGIN = 'api/plugins/pwa-push'

export function pushBase(): URL {
  const base = browserBootstrap()?.basePath

  return typeof base === 'string' ? new URL(`${base}/`, window.location.origin) : new URL('./', document.baseURI)
}

function pushUrl(path: string): string {
  return new URL(`${PLUGIN}/${path.replace(/^\/+/, '')}`, pushBase()).href
}

export type PwaPushState = 'unsupported' | 'insecure' | 'denied' | 'off' | 'on' | 'error'

interface PushKeyResponse {
  devices?: number
  enabled?: boolean
  publicKey?: string
}

export function pwaPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

// One tab going hidden must not clear another visible tab's presence.
const clientId = `web-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(pushUrl(path), {
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    ...init
  })

  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}`)
  }

  return (await response.json()) as T
}

/** The VAPID key arrives base64url; PushManager wants bytes. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = window.atob(padded)
  // A fresh ArrayBuffer-backed view: applicationServerKey rejects a
  // SharedArrayBuffer-backed one.
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))

  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index)
  }

  return bytes
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pwaPushSupported()) {
    return null
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration(pushBase().href)

    return (await reg?.pushManager.getSubscription()) ?? null
  } catch {
    return null
  }
}

export async function pwaPushState(): Promise<PwaPushState> {
  if (!pwaPushSupported()) {
    return typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : 'unsupported'
  }

  if (Notification.permission === 'denied') {
    return 'denied'
  }

  return (await currentPushSubscription()) ? 'on' : 'off'
}

async function registerSubscription(subscription: PushSubscription): Promise<boolean> {
  const result = await call<{ ok?: boolean }>('/subscribe', {
    body: JSON.stringify({ ...subscription.toJSON(), userAgent: navigator.userAgent }),
    method: 'POST'
  }).catch(() => null)

  return result?.ok === true
}

/** Must run inside a click: the permission prompt needs a gesture. */
export async function enablePwaPush(): Promise<PwaPushState> {
  if (!pwaPushSupported()) {
    return typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : 'unsupported'
  }

  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()

  if (permission !== 'granted') {
    return 'denied'
  }

  const key = await call<PushKeyResponse>('/key')

  if (!key.publicKey || key.enabled === false) {
    return 'error'
  }

  const reg = await notificationWorker()

  if (!reg) {
    return 'error'
  }

  const existing = await reg.pushManager.getSubscription()

  const subscription =
    existing ??
    (await reg.pushManager.subscribe({
      applicationServerKey: keyBytes(key.publicKey),
      userVisibleOnly: true
    }))

  if (!(await registerSubscription(subscription))) {
    if (!existing) {
      await subscription.unsubscribe().catch(() => undefined)
    }

    return 'error'
  }

  startPresence()

  return 'on'
}

export async function disablePwaPush(): Promise<PwaPushState> {
  try {
    const subscription = await currentPushSubscription()
    if (subscription) {
      try {
        await call('/unsubscribe', {
          body: JSON.stringify({ clientId, endpoint: subscription.endpoint }),
          method: 'POST'
        })
      } finally {
        await subscription.unsubscribe().catch(() => undefined)
      }
    }
  } finally {
    stopPresence()
  }

  return 'off'
}

export async function sendTestPwaPush(): Promise<boolean> {
  try {
    const result = await call<{ ok?: boolean }>('/test', { body: '{}', method: 'POST' })

    return Boolean(result.ok)
  } catch {
    return false
  }
}

export async function pushDeviceCount(): Promise<number> {
  try {
    return (await call<PushKeyResponse>('/key')).devices ?? 0
  } catch {
    return 0
  }
}

let heartbeat: ReturnType<typeof setInterval> | undefined

function beat(): void {
  if (document.visibilityState === 'visible') {
    void call('/presence', { body: JSON.stringify({ clientId }), keepalive: true, method: 'POST' }).catch(() => undefined)
  }
}

function leave(): void {
  void call('/leave', { body: JSON.stringify({ clientId }), keepalive: true, method: 'POST' }).catch(() => undefined)
}

function syncPresence(): void {
  if (document.visibilityState === 'visible') {
    beat()
  } else {
    leave()
  }
}

export function startPresence(): void {
  if (heartbeat !== undefined) {
    return
  }

  beat()
  heartbeat = setInterval(beat, 45_000)
  document.addEventListener('visibilitychange', syncPresence)
  window.addEventListener('pagehide', leave)
}

export function stopPresence(): void {
  if (heartbeat !== undefined) {
    clearInterval(heartbeat)
    heartbeat = undefined
    document.removeEventListener('visibilitychange', syncPresence)
    window.removeEventListener('pagehide', leave)
    leave()
  }
}

/** Sync rotations that happened with or without a Webapp tab open. Never create a subscription here. */
export function installPwaPushBridge(): void {
  if (!pwaPushSupported()) {
    return
  }

  async function syncSubscription(): Promise<void> {
    if (Notification.permission !== 'granted') {
      return
    }

    const subscription = await currentPushSubscription()
    if (subscription && await registerSubscription(subscription)) {
      startPresence()
    }
  }

  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'hermes-push-resubscribe') {
      void syncSubscription()
    }
  })
  void syncSubscription()
}
