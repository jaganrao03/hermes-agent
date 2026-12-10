import { useAuiState } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import { type FC, useEffect, useMemo, useState } from 'react'

import { requestComposerGetDraft, requestComposerInsert, requestComposerSubmit } from '@/app/chat/composer/focus'
import { useComposerScope } from '@/app/chat/composer/scope'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import {
  $autoContinue,
  AUTO_CONTINUE_DELAY_MS,
  AUTO_CONTINUE_MAX,
  autoContinueHandled,
  autoContinueSteps,
  bumpAutoContinue,
  canAutoContinue,
  endAutoContinueChain,
  markAutoContinueHandled,
  repeatReason,
  setAutoContinue
} from '@/store/auto-continue'

import { type ContextMessage, useFollowUpResult } from './use-follow-up-result'

export { parseNextPromptSuggestions } from './use-follow-up-result'

interface FollowUpSuggestionsProps {
  sessionId: string
  fallbackSessionId?: string
  freshAfter?: number
  messages?: ContextMessage[]
}

/**
 * The tail of the settled transcript, shaped for the next-prompt model.
 *
 * Read HERE, in the leaf, and never in `AssistantMessageBody`: a `useAuiState`
 * selector subscribes its component to thread-wide state, and the message ROOT
 * re-rendering on a status flip is the exact invalidation widening that
 * `status-invalidation-scope.test.tsx` counts renders to prevent.
 */
const useSettledThreadContext = (): ContextMessage[] | null => {
  const json = useAuiState(s => {
    if (s.thread.isRunning || s.thread.messages.at(-1)?.id !== s.message.id) {return null}
    const exchanges: { role: 'user' | 'assistant'; content: string }[][] = []

    for (const message of s.thread.messages) {
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim()

      if (!text) {continue}
      // Head/tail clipping bounds both transport and model cost, keeping the
      // conclusion of a long reply rather than only its opening narration.
      const content = text.length > 1200 ? `${text.slice(0, 300)} … ${text.slice(-900)}` : text

      if (message.role === 'user') {exchanges.push([{ role: 'user', content }])}
      else if (message.role === 'assistant' && exchanges.length > 0) {
        const exchange = exchanges[exchanges.length - 1]
        exchange.splice(1, 1, { role: 'assistant', content })
      }
    }

    return JSON.stringify(exchanges.slice(-4).flat())
  })

  return useMemo(() => (json === null ? null : (JSON.parse(json) as ContextMessage[])), [json])
}

/**
 * Follow-up chips under the latest settled reply.
 */
export const FollowUpSuggestions: FC<FollowUpSuggestionsProps> = props =>
  // A caller-supplied transcript (tests, and any embedding that already has the
  // messages) must not need a runtime provider just to mount this leaf.
  props.messages ? (
    <FollowUpSuggestionsBody {...props} messages={props.messages} />
  ) : (
    <FollowUpSuggestionsLive {...props} />
  )

/** Live path: the only component that subscribes, and the only one that decides
 *  whether a reply is settled enough to offer chips. Both live here so the
 *  message ROOT reads no thread state for follow-ups at all. */
const FollowUpSuggestionsLive: FC<FollowUpSuggestionsProps> = props => {
  const messages = useSettledThreadContext()

  return messages ? <FollowUpSuggestionsBody {...props} messages={messages} /> : null
}

const FollowUpSuggestionsBody: FC<FollowUpSuggestionsProps> = ({ fallbackSessionId, freshAfter, messages, sessionId }) => {
  const scope = useComposerScope()
  const autoOn = useStore($autoContinue)
  const [autoSteps, setAutoSteps] = useState(() => autoContinueSteps(sessionId))
  const contextKey = JSON.stringify(messages ?? [])
  const { result, retry, retrying, suggestions } = useFollowUpResult({ contextKey, fallbackSessionId, freshAfter, sessionId })

  /**
   * Auto-continue: send the first chip once this reply settles, so a chain of
   * small steps runs on its own. The delay keeps the answer readable and
   * cancellable, and a draft in the composer means the user is writing — sending
   * would replace it, so the chain stops instead.
   */
  useEffect(() => {
    const [next] = suggestions

    if (!autoOn || !next || !canAutoContinue(sessionId)) {return}

    // One auto-send per settled reply: re-entering for the same context would
    // re-offer the chip it just sent and stop a healthy chain on the spot.
    if (autoContinueHandled(sessionId) === contextKey) {return}

    const timer = setTimeout(() => {
      void (async () => {
        if (!canAutoContinue(sessionId)) {return}

        // This reply is spent whether the send lands, repeats or fails.
        markAutoContinueHandled(sessionId, contextKey)

        const draft = await requestComposerGetDraft([sessionId], { active: true }).catch(() => null)

        if (draft?.text?.trim()) {
          endAutoContinueChain(sessionId)
          setAutoSteps(autoContinueSteps(sessionId))

          return
        }

        if (!canAutoContinue(sessionId)) {return}

        // A repeat is not progress: the chain ends here instead of spending a call
        // on a step it already took.
        if (repeatReason(sessionId, next, suggestions)) {
          endAutoContinueChain(sessionId)
          setAutoSteps(autoContinueSteps(sessionId))

          return
        }

        setAutoSteps(bumpAutoContinue(sessionId, { text: next, suggestions }))

        if (!requestComposerSubmit(next, { target: scope.target })) {
          endAutoContinueChain(sessionId)
        }
      })()
    }, AUTO_CONTINUE_DELAY_MS)

    return () => clearTimeout(timer)
  }, [autoOn, contextKey, scope.target, sessionId, suggestions])

  if (suggestions.length > 0) {
    return (
      <div className="flex flex-wrap items-center gap-1.5 px-(--message-text-indent) pb-1" data-slot="assistant-follow-up-suggestions">
        {suggestions.map((suggestion, index) => (
          <Button key={`${index}-${suggestion}`} onClick={() => requestComposerInsert(suggestion, { mode: 'block', target: scope.target })} size="xs" type="button" variant="outline">
            {suggestion}
          </Button>
        ))}
        <Tip label={autoOn
          ? `Sending the first suggestion by itself, up to ${AUTO_CONTINUE_MAX} steps. Click to stop.`
          : `Send the first suggestion by itself, up to ${AUTO_CONTINUE_MAX} steps`}>
          <Button
            aria-pressed={autoOn}
            className="text-muted-foreground"
            data-slot="follow-up-auto-continue"
            onClick={() => setAutoContinue(!autoOn)}
            size="xs"
            type="button"
            variant="ghost">
            {autoOn ? `Auto ${autoSteps}/${AUTO_CONTINUE_MAX}` : 'Auto'}
          </Button>
        </Tip>
      </div>
    )
  }

  if (result === 'idle' || (result === 'loading' && !retrying)) {return null}

  const statusLabel = result === 'failed' ? 'Couldn’t load follow-up suggestions.'
    : result === 'empty' ? 'No follow-up suggestions.'
    : 'Retrying follow-up suggestions…'

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-(--message-text-indent) pb-1" data-slot="assistant-follow-up-suggestions">
      <span className="text-xs text-muted-foreground" role="status">{statusLabel}</span>
      {result === 'failed' && (
        <Button onClick={retry} size="xs" type="button" variant="ghost">Retry</Button>
      )}
    </div>
  )
}
