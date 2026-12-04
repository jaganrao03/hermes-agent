import type * as HermesSdk from '@hermes/plugin-sdk'
import { atom } from 'nanostores'
import { afterEach, describe, expect, it, vi } from 'vitest'

const gatewayState = atom<'closed' | 'open'>('closed')

const listPersistedSessions = vi.fn(async (_route: unknown, options: { profile: string }) => ({
  sessions: [{ id: `${options.profile}-bot`, profile: options.profile, started_at: 1, title: 'Bot Chat' }]
}))

const setPersistedSessionHidden = vi.fn(
  async (_route: unknown, _options: { hidden: boolean; profile: string; sessionId: string }) => ({
    hidden: true,
    ok: true
  })
)

const request = vi.fn(async (method: string) =>
  method === 'profiles.list' ? { profiles: [{ name: 'alpha' }, { name: 'beta' }] } : {}
)

vi.mock('@hermes/plugin-sdk', async importOriginal => {
  const sdk = await importOriginal<typeof HermesSdk>()

  return {
    ...sdk,
    host: {
      ...sdk.host,
      listPersistedSessions,
      onEvent: vi.fn(() => () => undefined),
      profileRoutes: vi.fn(async () => []),
      request,
      setPersistedSessionHidden,
      state: {
        ...sdk.host.state,
        gateway: gatewayState,
        profile: atom('default')
      }
    }
  }
})

const { createPluginContext } = await import('@/contrib/plugin')
const { default: plugin } = await import('./plugin')
const { $lastRoster } = await import('./data')

const flushSweep = async () => {
  // Past the scheduler's start delay (it waits out Bot Mode's first paint).
  await vi.advanceTimersByTimeAsync(2100)
  await Promise.resolve()
}

/** Let every already-resolved promise in the sweep chain run to completion. */
const settle = async () => {
  for (let i = 0; i < 40; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  gatewayState.set('closed')
  $lastRoster.set([])
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('Bot Mode hidden-session reconciliation lifecycle', () => {
  it('uses persisted REST on load/reconnect and stops with plugin disposal', async () => {
    vi.useFakeTimers()
    const disposers: Array<() => void> = []

    plugin.register(createPluginContext(plugin.id, dispose => disposers.push(dispose)))

    gatewayState.set('open')
    await flushSweep()
    gatewayState.set('closed')
    gatewayState.set('open')
    await flushSweep()
    gatewayState.set('closed')
    gatewayState.set('open')
    await flushSweep()

    expect(listPersistedSessions).toHaveBeenCalledTimes(2)
    expect(listPersistedSessions.mock.calls.map(([, options]) => options.profile)).toEqual(['alpha', 'beta'])
    expect(setPersistedSessionHidden).toHaveBeenCalledTimes(2)
    expect(setPersistedSessionHidden.mock.calls.map(([, options]) => options)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hidden: true, profile: 'alpha', sessionId: 'alpha-bot' }),
        expect.objectContaining({ hidden: true, profile: 'beta', sessionId: 'beta-bot' })
      ])
    )
    expect(request.mock.calls.some(([method]) => method === 'session.list' || method === 'session.set_hidden')).toBe(
      false
    )

    // Reconnects inside the cooldown re-read nothing: the roster was
    // reconciled seconds ago and no candidate can be newer than the grace
    // period that gate the skip.
    expect(listPersistedSessions).toHaveBeenCalledTimes(2)

    // ...and the cooldown does expire: a later reconnect sweeps again.
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000)
    gatewayState.set('closed')
    gatewayState.set('open')
    await flushSweep()
    await settle()

    expect(listPersistedSessions).toHaveBeenCalledTimes(4)

    disposers.forEach(dispose => dispose())
    const readsAtDispose = listPersistedSessions.mock.calls.length

    gatewayState.set('closed')
    gatewayState.set('open')
    await flushSweep()

    expect(listPersistedSessions).toHaveBeenCalledTimes(readsAtDispose)
  })

  it('never holds more than three profile reads in flight', async () => {
    vi.useFakeTimers()
    const releases: Array<() => void> = []
    let inFlight = 0
    let peak = 0

    listPersistedSessions.mockImplementation(
      () =>
        new Promise(resolve => {
          inFlight += 1
          peak = Math.max(peak, inFlight)
          releases.push(() => {
            inFlight -= 1
            resolve({ sessions: [] })
          })
        })
    )
    $lastRoster.set(['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'].map(name => ({ name })))

    const disposers: Array<() => void> = []

    plugin.register(createPluginContext(plugin.id, dispose => disposers.push(dispose)))
    await flushSweep()
    await settle()

    // Six profiles, three at a time — the fan-out that used to be six
    // simultaneous session.list calls on the UI's own gateway.
    expect(peak).toBe(3)
    expect(releases).toHaveLength(3)

    while (releases.length) {
      releases.splice(0).forEach(release => release())
      await settle()
    }

    expect(listPersistedSessions).toHaveBeenCalledTimes(6)
    expect(peak).toBe(3)

    disposers.forEach(dispose => dispose())
  })
})
