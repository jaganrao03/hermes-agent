import { type KeyboardEvent, type RefObject, useEffect, useRef } from 'react'

import { isHandheldBrowser } from '@/lib/platform'

import { insertComposerLineBreak, watchForImeEnterBreak } from '../rich-editor'

type Editor = HTMLDivElement

/** Handle both keydown and the keyless native edit sent by some phone keyboards. */
export function useHandheldReturn(
  editorRef: RefObject<Editor | null>,
  composingRef: RefObject<boolean>,
  recordUndo: () => void,
  flush: (editor: Editor) => void
) {
  const inserting = useRef(false)
  const insert = (editor: Editor) => {
    if (editor !== editorRef.current || !editor.isContentEditable || inserting.current) {
      return
    }

    inserting.current = true
    try {
      recordUndo()
      if (insertComposerLineBreak(editor)) {
        flush(editor)
      }
    } finally {
      inserting.current = false
    }
  }
  const insertRef = useRef(insert)

  insertRef.current = insert

  useEffect(() => {
    const handle = (event: InputEvent) => {
      const editor = editorRef.current

      if (!editor || event.target !== editor || !editor.isContentEditable || !isHandheldBrowser() || inserting.current ||
          event.defaultPrevented || !event.cancelable ||
          (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak')) {
        return
      }

      if (event.isComposing || composingRef.current) {
        watchForImeEnterBreak(editor, () => insertRef.current(editor))
        return
      }

      event.preventDefault()
      insertRef.current(editor)
    }

    document.addEventListener('beforeinput', handle, true)
    return () => document.removeEventListener('beforeinput', handle, true)
  }, [editorRef, composingRef])

  return (event: KeyboardEvent<Editor>) => {
    const native = event.nativeEvent
    const enter = event.key === 'Enter' || (event.keyCode === 229 && event.code === 'Enter')

    if (!enter || event.altKey || event.ctrlKey || event.metaKey || !isHandheldBrowser()) {
      return false
    }

    event.stopPropagation()
    const editor = event.currentTarget

    if (native.isComposing || composingRef.current || event.keyCode === 229) {
      // Let the IME finish its preedit; add the break only if it made none.
      watchForImeEnterBreak(editor, () => insertRef.current(editor))
    } else {
      event.preventDefault()
      insert(editor)
    }

    return true
  }
}
