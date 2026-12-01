import { act, cleanup } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, type Locale, useI18n } from '@/i18n'
import { TRANSLATIONS } from '@/i18n/catalog'
import { $composerAttachments } from '@/store/composer'
import { $notifications, clearNotifications } from '@/store/notifications'

import { actRender, Harness, type HarnessHandle } from './index-test-utils'

const FILE = {
  id: 'file:handoff.md',
  kind: 'file',
  label: 'handoff.md',
  path: '/Users/alice/handoff.md',
  refText: '@file:`/Users/alice/handoff.md`'
} as const

const configClient = { getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }

// The slash-with-attachment refusal reads its words from the catalog at call time. A locale switch
// must reach a submit handle the composer already holds, not leave it speaking the old language.
describe('usePromptActions slash-with-attachment notice follows a live locale switch', () => {
  afterEach(() => {
    cleanup()
    clearNotifications()
    $composerAttachments.set([])
  })

  it('words the refusal in the language selected after mount', async () => {
    let setLocale: (next: Locale) => Promise<void> = async () => {}
    let handle: HarnessHandle | null = null

    function Probe() {
      const i18n = useI18n()

      useEffect(() => {
        setLocale = i18n.setLocale
      }, [i18n.setLocale])

      return null
    }

    await actRender(
      <I18nProvider configClient={configClient} initialLocale="en">
        <Probe />
        <Harness
          onReady={h => (handle = h)}
          refreshSessions={async () => undefined}
          requestGateway={vi.fn(async () => ({}) as never)}
        />
      </I18nProvider>
    )

    const refusal = async () => {
      clearNotifications()
      expect(await handle!.submitText('/goal align with the handoff doc', { attachments: [FILE] })).toBe(false)

      return $notifications.get().map(note => note.message)
    }

    expect(TRANSLATIONS.ja.desktop.slashCommandIgnoredBody).not.toBe(TRANSLATIONS.en.desktop.slashCommandIgnoredBody)
    expect(await refusal()).toContain(TRANSLATIONS.en.desktop.slashCommandIgnoredBody)

    await act(async () => setLocale('ja'))

    expect(await refusal()).toContain(TRANSLATIONS.ja.desktop.slashCommandIgnoredBody)
  })
})
