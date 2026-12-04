import { useEffect, useRef } from 'react'

import { describeComposerBeforeInput, noteComposerKeyEvent } from '../composer-input-log'

type Options = {
  /** The live editor, or null while the composer is unmounted. */
  getEditor: () => HTMLDivElement | null
  /** Insert the break ourselves; called with the editor the event landed in. */
  onLineBreak: (editor: HTMLDivElement) => void
  /** An IME preedit owns the caret — the break will follow its commit. */
  isComposing: () => boolean
  /** True on phone/tablet surfaces, where a keyboard Enter means "new line". */
  wantsLineBreak: () => boolean
  /** The composer itself just inserted this break (a keydown beat the engine). */
  justClaimedBreak: () => boolean
}

/**
 * Watch the native `beforeinput`, which React's `onBeforeInput` is not: React
 * still derives that prop from a keypress/textInput polyfill, so it never fires
 * for the event an Android soft keyboard actually produces.
 *
 * That matters most for Enter. A phone routes the key through the IME, so the
 * composer may get no usable keydown at all (or keyCode 229) — but the engine
 * still announces the edit it is about to make as `beforeinput` with
 * `insertParagraph` / `insertLineBreak`. Claiming that announcement and doing
 * the insertion ourselves is the only mechanism that does not depend on the
 * keyboard or the engine finishing the job.
 */
export function useComposerNativeBeforeInput({ getEditor, onLineBreak, isComposing, wantsLineBreak, justClaimedBreak }: Options) {
  const latest = useRef({ getEditor, onLineBreak, isComposing, wantsLineBreak, justClaimedBreak })

  latest.current = { getEditor, onLineBreak, isComposing, wantsLineBreak, justClaimedBreak }

  useEffect(() => {
    const handleBeforeInput = (event: Event) => {
      const editor = latest.current.getEditor()

      if (!editor?.isConnected) {
        return
      }

      const target = event.target

      if (!(target instanceof Node) || !editor.contains(target)) {
        return
      }

      const inputType = (event as InputEvent).inputType

      // A React-synthesized beforeinput carries no inputType; the native one
      // always does. Skipping those keeps the log honest.
      if (!inputType) {
        return
      }

      noteComposerKeyEvent(describeComposerBeforeInput(event as InputEvent, editor.textContent || ''))

      if (inputType !== 'insertParagraph' && inputType !== 'insertLineBreak') {
        return
      }

      if (!latest.current.wantsLineBreak()) {
        return
      }

      event.preventDefault()

      // Still not ours to insert: a preedit owns the caret, or the keydown
      // handler already produced this very break and the engine announced it
      // anyway. The default stays stopped either way, so one Enter is one line.
      if (latest.current.isComposing() || latest.current.justClaimedBreak()) {
        return
      }

      latest.current.onLineBreak(editor)
    }

    document.addEventListener('beforeinput', handleBeforeInput, true)

    return () => document.removeEventListener('beforeinput', handleBeforeInput, true)
  }, [])
}
