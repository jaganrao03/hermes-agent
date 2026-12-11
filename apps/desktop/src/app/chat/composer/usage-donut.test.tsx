import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PRIMARY_SESSION_VIEW, SessionViewProvider } from '@/app/chat/session-view'
import { I18nProvider } from '@/i18n'
import { createBundleFreshness } from '@/lib/browser-bundle-freshness'
import { resetUsageLimits } from '@/store/usage-limits'

import { UsageDonut } from './usage-donut'

const api = vi.fn()

beforeEach(() => {
  api.mockReset()
  resetUsageLimits()
  vi.stubGlobal('hermesDesktop', { api })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderDonut(provider: string) {
  return render(<UsageDonut provider={provider} />, {
    wrapper: ({ children }) => <I18nProvider configClient={null} initialLocale="en">{children}</I18nProvider>
  })
}

const win = (label: string, remaining: number) => ({
  label, used_percent: 100 - remaining, remaining_percent: remaining, resets_at: null, detail: null, scope: 'account'
})

const row = (provider: string, name: string, over = {}) => ({
  provider, name, title: null, plan: null, source: null, fetched_at: null,
  windows: [], details: [], unavailable_reason: null, state: 'ready', ...over
})

describe('UsageDonut', () => {
  it('shows the loaded build inside the ring even if the published build differs and quota is absent', async () => {
    const entry = window.document.createElement('script')
    entry.type = 'module'
    entry.src = '/assets/index-Ab39xyz8.js'
    window.document.head.append(entry)
    const freshness = createBundleFreshness(async <T,>() => ({ asset: 'index-Newer123.js' }) as T)
    try {
      api.mockResolvedValue({ providers: [] })
      renderDonut('')
      const button = await screen.findByTestId('usage-donut')
      expect(button.querySelector('svg text')?.textContent).toBe('Ab39')
      expect(button.getAttribute('aria-label')).toContain('index-Ab39xyz8.js')
      fireEvent.click(button)
      expect(await screen.findByText('index-Ab39xyz8.js')).toBeTruthy()
      expect(await screen.findByText('index-Newer123.js')).toBeTruthy()
    } finally {
      freshness.stop()
      entry.remove()
    }
  })

  it('draws an arc for the current provider and fetches once', async () => {
    api.mockResolvedValue({ providers: [row('anthropic', 'Anthropic', { windows: [win('Current week', 17)] })] })
    render(<UsageDonut provider="anthropic" />)

    const button = await screen.findByTestId('usage-donut')

    expect(button.getAttribute('aria-label')).toMatch(/Anthropic: 17% left \(Current week\)/)
    expect(button.querySelectorAll('circle')[1].getAttribute('class')).toContain('stroke-amber-500')
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('keeps the button in place while loading and shows available limits for other providers', async () => {
    api.mockResolvedValue({ providers: [row('anthropic', 'Anthropic', { windows: [win('Week', 50)] })] })
    renderDonut('gemini')
    const button = screen.getByRole('button', { name: /Checking limits/ })
    expect(await screen.findByRole('button', { name: 'Limits' })).toBe(button)
    fireEvent.click(button)
    expect(await screen.findByText('50% left')).toBeTruthy()
    expect(api).toHaveBeenCalledTimes(1)
  })

  it('keeps limits discoverable when the request fails', async () => {
    api.mockRejectedValue(new Error('down'))
    renderDonut('anthropic')
    fireEvent.click(await screen.findByRole('button', { name: /Could not read limits/ }))
    expect(await screen.findByText('Could not read limits.')).toBeTruthy()
  })

  it('falls back to the live session provider when the chat-bar snapshot has none', async () => {
    api.mockResolvedValue({ providers: [row('openai-codex', 'OpenAI Codex', { windows: [win('Weekly', 0)] })] })
    render(
      <SessionViewProvider value={{ ...PRIMARY_SESSION_VIEW, $provider: atom('openai-codex') }}>
        <UsageDonut provider="" />
      </SessionViewProvider>
    )

    const button = await screen.findByTestId('usage-donut')

    expect(button.getAttribute('aria-label')).toMatch(/OpenAI Codex: 0% left/)
  })
})
