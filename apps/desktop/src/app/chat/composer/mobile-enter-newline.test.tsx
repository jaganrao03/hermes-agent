// @vitest-environment jsdom
// A phone's soft keyboard has no Shift or Ctrl key, so plain Enter inserts a
// line break on touch-first browser surfaces (phone, tablet, TV). Desktop
// browsers and the native desktop app keep Enter-to-send; Ctrl/Cmd+Enter sends
// an idle draft on every surface.
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $touchPointer } from '@/lib/touch-interaction'
import { mainComposerScope } from '@/store/composer'

import { RICH_INPUT_SLOT } from './rich-editor'
import type { ChatBarState } from './types'

import { ChatBar } from './index'

const state: ChatBarState = {
  model: { canSwitch: false, model: '', provider: '' },
  tools: { enabled: false, label: '' },
  voice: { enabled: false, active: false }
}

afterEach(() => {
  cleanup()
  $touchPointer.set(false)
  delete document.documentElement.dataset.hermesDesktopHost
  mainComposerScope.clear()
})

function Harness({ onSubmit }: { onSubmit: (text: string) => Promise<boolean> }) {
  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: [] as ThreadMessageLike[],
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <ChatBar
            busy={false}
            disabled={false}
            gateway={null}
            onCancel={vi.fn()}
            onSubmit={onSubmit}
            state={state}
          />
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

async function typeHello(touch: boolean, browserHosted = touch) {
  $touchPointer.set(touch)

  if (browserHosted) {
    document.documentElement.dataset.hermesDesktopHost = 'browser'
  } else {
    delete document.documentElement.dataset.hermesDesktopHost
  }

  const onSubmit = vi.fn(async (_text: string) => true)
  const view = render(<Harness onSubmit={onSubmit} />)
  const editor = view.container.querySelector<HTMLElement>(`[data-slot="${RICH_INPUT_SLOT}"]`)!

  // jsdom does not make contenteditable focusable like Chromium does.
  editor.tabIndex = 0

  await act(async () => {
    editor.focus()
    editor.textContent = 'hello'
    fireEvent.input(editor)
  })

  return { ...view, editor, onSubmit }
}

describe('composer Enter on touch layouts', () => {
  it('inserts a line break for Enter on a touch layout instead of sending', async () => {
    const doc = globalThis.document
    const execCommand = vi.fn(() => true)

    Object.defineProperty(doc, 'execCommand', { configurable: true, value: execCommand })

    try {
      const { editor, onSubmit } = await typeHello(true)

      let notPrevented = false

      await act(async () => {
        notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
      })

      expect(notPrevented).toBe(false)
      expect(execCommand).toHaveBeenCalledWith('insertLineBreak')
      expect(onSubmit).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(doc, 'execCommand')
    }
  })

  it('sends for Ctrl+Enter on a browser-hosted touch layout', async () => {
    const { editor, onSubmit } = await typeHello(true)
    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { ctrlKey: true, key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('keeps Enter-to-send on a desktop browser', async () => {
    const { editor, onSubmit } = await typeHello(false, true)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('inserts a line break for Enter on a TV browser', async () => {
    const doc = globalThis.document
    const execCommand = vi.fn(() => true)

    const userAgent = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 12; BRAVIA 4K) AppleWebKit/537.36')

    Object.defineProperty(doc, 'execCommand', { configurable: true, value: execCommand })

    try {
      const { editor, onSubmit } = await typeHello(false, true)

      let notPrevented = false

      await act(async () => {
        notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
      })

      expect(notPrevented).toBe(false)
      expect(execCommand).toHaveBeenCalledWith('insertLineBreak')
      expect(onSubmit).not.toHaveBeenCalled()
    } finally {
      userAgent.mockRestore()
      Reflect.deleteProperty(doc, 'execCommand')
    }
  })

  it('keeps Enter-to-send in the native desktop app', async () => {
    const { editor, onSubmit } = await typeHello(false, false)

    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' })
    })

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })
})
