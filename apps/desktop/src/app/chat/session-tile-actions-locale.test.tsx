import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, useI18n } from '@/i18n'
import { TRANSLATIONS } from '@/i18n/catalog'

import { MAIN_COMPOSER_SCOPE } from './composer/scope'

const { $notifications, clearNotifications } = await import('@/store/notifications')
const { useSessionTileActions } = await import('./session-tile-actions')

const FILE = {
  id: 'file:handoff.md',
  kind: 'file',
  label: 'handoff.md',
  path: '/Users/alice/handoff.md',
  refText: '@file:`/Users/alice/handoff.md`'
} as const

const configClient = { getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider configClient={configClient} initialLocale="en">
    {children}
  </I18nProvider>
)

// A tile's composer keeps one submit handle across a language change. The refusal it shows for a
// slash command sent with an attachment must be worded in the language selected NOW.
describe('useSessionTileActions slash-with-attachment notice follows a live locale switch', () => {
  afterEach(() => clearNotifications())

  it('words the refusal in the language selected after mount', async () => {
    const { result } = renderHook(
      () => ({
        i18n: useI18n(),
        tile: useSessionTileActions({
          requestGateway: vi.fn(async () => ({}) as never),
          runtimeId: 'rt-tile-locale',
          scope: MAIN_COMPOSER_SCOPE,
          storedSessionId: 'stored-tile-locale'
        })
      }),
      { wrapper }
    )

    const refusal = async () => {
      clearNotifications()
      await act(async () => {
        expect(await result.current.tile.submitText('/goal align with the handoff doc', { attachments: [FILE] })).toBe(false)
      })

      return $notifications.get().map(note => note.message)
    }

    expect(TRANSLATIONS.ja.desktop.slashCommandIgnoredBody).not.toBe(TRANSLATIONS.en.desktop.slashCommandIgnoredBody)
    expect(await refusal()).toContain(TRANSLATIONS.en.desktop.slashCommandIgnoredBody)

    await act(async () => result.current.i18n.setLocale('ja'))

    expect(await refusal()).toContain(TRANSLATIONS.ja.desktop.slashCommandIgnoredBody)
  })
})
