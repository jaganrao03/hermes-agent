// @vitest-environment jsdom
// Enter sends on every surface, including phone, tablet and TV soft keyboards.
// Shift+Enter inserts a line break. Ctrl/Cmd+Enter also sends, and Alt+Enter
// is deliberately not a shortcut.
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

describe('composer Enter sends on every surface', () => {
  it('sends for Enter on a touch layout', async () => {
    const { editor, onSubmit } = await typeHello(true)

    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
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

  it('sends for Enter on a TV browser', async () => {
    const { editor, onSubmit } = await typeHello(false, true)

    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter' })
    })

    expect(notPrevented).toBe(false)
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('hello')
  })

  it('leaves Shift+Enter to insert a line break', async () => {
    const { editor, onSubmit } = await typeHello(true)

    let notPrevented = false

    await act(async () => {
      notPrevented = fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })
    })

    expect(notPrevented).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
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
