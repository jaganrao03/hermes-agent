// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { enablePwaPush, installPwaPushBridge, pushDeviceCount, sendTestPwaPush, startPresence, stopPresence } from './pwa-push'

const { worker } = vi.hoisted(() => ({ worker: vi.fn() }))
vi.mock('./browser-notifications', () => ({ notificationWorker: worker }))

describe('push API URLs', () => {
  afterEach(() => {
    stopPresence()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('fetches the key endpoint under the webapp prefix without a double slash', async () => {
    vi.spyOn(document, 'baseURI', 'get').mockReturnValue('https://example.test/hermes/')
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ devices: 2 }) }))
    vi.stubGlobal('fetch', fetchMock)

    expect(await pushDeviceCount()).toBe(2)
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/hermes/api/plugins/pwa-push/key', expect.anything())
  })

  it('rolls back a new browser subscription if the gateway rejects registration', async () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.stubGlobal('navigator', { serviceWorker: {} })
    const unsubscribe = vi.fn(async () => true)
    worker.mockResolvedValue({ pushManager: {
      getSubscription: async () => null,
      subscribe: async () => ({ toJSON: () => ({}), unsubscribe })
    } })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/key')
      ? { ok: true, json: async () => ({ publicKey: 'AA' }) }
      : { ok: false, status: 503 }))

    await expect(enablePwaPush()).resolves.toBe('error')
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('leaves when hidden, avoids hidden heartbeats, and resumes when visible', () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const fetchMock = vi.fn(async (_url: string) => ({ ok: true, json: async () => ({ ok: true }) }))
    vi.stubGlobal('fetch', fetchMock)

    startPresence()
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(45_000)
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))

    expect(fetchMock.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['presence', 'leave', 'presence', 'leave'])
  })

  it('registers existing subscriptions on boot and rotation without requesting permission', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('PushManager', class {})
    const requestPermission = vi.fn()
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission })
    const serviceWorker = new EventTarget()
    const subscription = (endpoint: string) => ({ toJSON: () => ({ endpoint }) })
    const getSubscription = vi.fn(async () => subscription('https://push.example.test/old'))
    const subscribe = vi.fn()
    Object.assign(serviceWorker, { getRegistration: async () => ({ pushManager: { getSubscription, subscribe } }) })
    vi.stubGlobal('navigator', { serviceWorker, userAgent: 'test browser' })
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => ({ ok: true }) }))
    vi.stubGlobal('fetch', fetchMock)

    const endpointCalls = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/subscribe'))
      .map(([, init]) => JSON.parse(String(init.body)).endpoint)
    installPwaPushBridge()
    await vi.waitFor(() => expect(endpointCalls()).toEqual(['https://push.example.test/old']))

    getSubscription.mockResolvedValueOnce(subscription('https://push.example.test/new'))
    serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'hermes-push-resubscribe' } }))
    await vi.waitFor(() => expect(endpointCalls()).toEqual(['https://push.example.test/old', 'https://push.example.test/new']))
    expect(requestPermission).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it.each(['/', '/hermes/'])('subscribes, sends presence and tests push at base %s', async base => {
    vi.spyOn(document, 'baseURI', 'get').mockReturnValue(`https://example.test${base}`)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })
    const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/device', keys: { auth: 'a', p256dh: 'b' } }) }
    const registration = { active: true, pushManager: { getSubscription: vi.fn(async () => subscription) } }
    worker.mockResolvedValue(registration)
    vi.stubGlobal('navigator', { userAgent: 'test browser', serviceWorker: {} })

    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => (url.endsWith('/key') ? { publicKey: 'AA' } : { ok: true })
    }))

    vi.stubGlobal('fetch', fetchMock)

    expect(await enablePwaPush()).toBe('on')
    expect(worker).toHaveBeenCalled()
    expect(await sendTestPwaPush()).toBe(true)
    const root = `https://example.test${base}api/plugins/pwa-push`
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${root}/key`, `${root}/subscribe`, `${root}/presence`, `${root}/test`
    ])
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST' })
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: 'POST' })
    expect(fetchMock.mock.calls[3][1]).toMatchObject({ method: 'POST' })
  })
})
