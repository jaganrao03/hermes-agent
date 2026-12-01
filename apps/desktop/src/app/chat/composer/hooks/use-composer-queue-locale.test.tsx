import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TRANSLATIONS } from '@/i18n/catalog'
import { $queuedPromptsBySession } from '@/store/composer-queue'
import { $notifications, clearNotifications } from '@/store/notifications'

import type { ChatBarProps } from '../types'

import { useComposerQueue } from './use-composer-queue'

const FILE = { id: 'file:a.md', kind: 'file', label: 'a.md', path: '/a.md', refText: '@file:`/a.md`' } as const
const state = vi.hoisted(() => ({ t: null as unknown }))

vi.mock('@/i18n', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useI18n: () => ({ t: state.t })
}))

// A pack that translates `desktop` but leaves `composer` untouched keeps `t.composer` referentially equal
// across the switch, so a callback keyed only on `t.composer` would keep speaking the old language.
describe('useComposerQueue slash-with-attachment notice follows a pack that only retranslates `desktop`', () => {
  afterEach(() => {
    cleanup()
    clearNotifications()
    $queuedPromptsBySession.set({})
  })

  it('words the refusal in the pack selected after mount', () => {
    const { en, ja } = TRANSLATIONS
    const pack = { ...en, desktop: ja.desktop }

    // Props are built once: a fresh array/function per render would refresh the callback and mask a stale closure.
    const props = {
      activeQueueSessionKey: 'stored-session-locale',
      attachments: [FILE] as never,
      busy: true,
      clearDraft: () => undefined,
      draftRef: { current: '/goal align with the handoff doc' },
      focusInput: () => undefined,
      loadIntoComposer: () => undefined,
      onCancel: vi.fn(),
      onSteer: undefined,
      onSubmit: vi.fn<ChatBarProps['onSubmit']>(async () => true),
      queueEditRef: { current: null },
      queueSessionKey: 'stored-session-locale',
      sessionId: 'rt-session-locale'
    }

    state.t = en

    const hook = renderHook(() => useComposerQueue(props))

    const refusal = () => {
      clearNotifications()
      expect(hook.result.current.queueCurrentDraft()).toBe(false)

      return $notifications.get().map(note => note.message)
    }

    expect(pack.composer).toBe(en.composer)
    expect(ja.desktop.slashCommandIgnoredBody).not.toBe(en.desktop.slashCommandIgnoredBody)
    expect(refusal()).toContain(en.desktop.slashCommandIgnoredBody)

    state.t = pack
    hook.rerender()

    expect(refusal()).toContain(ja.desktop.slashCommandIgnoredBody)
  })
})
