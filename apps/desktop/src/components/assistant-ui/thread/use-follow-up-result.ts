import { useEffect, useState } from 'react'

import { pluginRest } from '@/api/plugins'

export interface ContextMessage { role: 'user' | 'assistant'; content: string }
interface NextPromptSuggestion { text?: string; timestamp?: number }
interface NextPromptResponse {
  suggestion?: null | NextPromptSuggestion
  suggestions?: null | NextPromptSuggestion[]
  error?: null | { timestamp?: number }
  status?: string
  timestamp?: number
}

/**
 * Read the stored turn's chips.
 *
 * With a turn time (the latest user message's gateway timestamp), a row is only
 * usable when it was generated at or after that message — otherwise it is the
 * PREVIOUS turn's row, and showing it under a newer reply strands every answer
 * with the last answer's chips. Without one, accept anything: there is nothing
 * to compare against.
 */
export const parseNextPromptSuggestions = (value: unknown, freshAfter?: number): string[] => {
  if (!value || typeof value !== 'object') {return []}
  const response = value as NextPromptResponse
  const candidates = Array.isArray(response.suggestions) ? response.suggestions : [response.suggestion]
  const suggestions: string[] = []
  const seen = new Set<string>()

  const usable = (timestamp: number | undefined): boolean =>
    freshAfter === undefined || (typeof timestamp === 'number' && timestamp >= freshAfter)

  for (const candidate of candidates) {
    const text = typeof candidate?.text === 'string' ? candidate.text.trim() : ''

    const timestamp = typeof candidate?.timestamp === 'number' && Number.isFinite(candidate.timestamp)
      ? candidate.timestamp : undefined

    const key = text.toLowerCase()

    if (!text || text.length > 120 || seen.has(key) || !usable(timestamp)) {continue}

    suggestions.push(text)
    seen.add(key)

    if (suggestions.length >= 3) {break}
  }

  return suggestions
}

/** Cached-row poll interval, and how long we wait for one before generating. */
const POLL_MS = 400
const POLL_ATTEMPTS = 25
// A pending lease can remain valid for 90 seconds in the plugin store.
const PENDING_POLL_ATTEMPTS = 225
/** Bounded backoff for transient transport failures. */
const RETRY_DELAYS = [2_000, 6_000, 15_000]


const NO_SUGGESTIONS: string[] = []

type Result = { status: 'idle' | 'loading' | 'empty' | 'failed' } | { status: 'ready'; suggestions: string[] }
type CacheRead = 'settled' | 'pending' | 'failed' | 'unreachable' | 'miss'

const fresh = (timestamp: number | undefined, floor: number | undefined): boolean =>
  floor === undefined || (typeof timestamp === 'number' && timestamp >= floor)

const failed = (result: NextPromptResponse, floor: number | undefined): boolean =>
  (result.status === 'failed' || Boolean(result.error)) && fresh(result.timestamp ?? result.error?.timestamp, floor)

interface Request {
  contextKey: string
  fallbackSessionId?: string
  freshAfter?: number
  sessionId: string
}

export function useFollowUpResult({ contextKey, fallbackSessionId, freshAfter, sessionId }: Request) {
  // The turn key prevents old chips, failures or retries leaking to the next reply.
  const turn = JSON.stringify([sessionId, fallbackSessionId, freshAfter, contextKey])
  const [reply, setReply] = useState<{ turn: string; result: Result }>()
  const [manual, setManual] = useState({ turn: '', attempt: 0 })
  const retryAttempt = manual.turn === turn ? manual.attempt : 0
  const result = reply?.turn === turn ? reply.result : { status: 'idle' as const }

  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const context = JSON.parse(contextKey) as ContextMessage[]
    const canGenerate = context.length >= 2
    const sessionIds = [...new Set([sessionId, fallbackSessionId].filter((id): id is string => Boolean(id)))]
    const publish = (result: Result) => { if (current) {setReply({ turn, result })} }
    const sleep = (ms: number): Promise<void> => new Promise(resolve => { timer = setTimeout(resolve, ms) })

    const settle = (result: NextPromptResponse): boolean => {
      const suggestions = parseNextPromptSuggestions(result, freshAfter)

      if (suggestions.length > 0) {
        publish({ status: 'ready', suggestions })

        return true
      }

      if (result.status === 'empty' && fresh(result.timestamp, freshAfter)) {
        publish({ status: 'empty' })

        return true
      }

      return false
    }

    const readCached = async (): Promise<CacheRead> => {
      let pending = false
      let rejected = false
      let read = false

      for (const candidateSessionId of sessionIds) {
        try {
          const result = await pluginRest<NextPromptResponse>('next-prompt',
            `/suggestion?session_id=${encodeURIComponent(candidateSessionId)}`, { timeoutMs: 3_000 })

          if (!current || settle(result)) {return 'settled'}

          read = true
          pending ||= result.status === 'pending' && fresh(result.timestamp, freshAfter)
          rejected ||= failed(result, freshAfter)
        } catch {
          // A failed earlier candidate must not hide a working fallback ID.
          if (!current) {return 'settled'}
        }
      }

      if (pending) {return 'pending'}
      if (rejected) {return 'failed'}

      return read ? 'miss' : 'unreachable'
    }

    const pollCached = async (): Promise<CacheRead> => {
      let misses = 0
      let pendingDeadline: number | undefined

      while (current) {
        const status = await readCached()

        if (!current || status === 'settled') {return 'settled'}
        if (status === 'failed') {return 'failed'}
        if (status === 'pending') {
          misses = 0
          pendingDeadline ??= Date.now() + PENDING_POLL_ATTEMPTS * POLL_MS
        } else if (++misses >= POLL_ATTEMPTS) {
          return status
        }

        if (pendingDeadline !== undefined && Date.now() >= pendingDeadline) {return status}
        await sleep(POLL_MS)
      }

      return 'settled'
    }

    const shouldGenerate = async (): Promise<boolean> => {
      // A click retries immediately: /generate already deduplicates in-flight leases.
      if (retryAttempt > 0 && canGenerate) {return true}
      const status = await pollCached()

      if (!current || status === 'settled') {return false}
      if (status === 'failed' || (!canGenerate && status !== 'miss')) {
        publish({ status: 'failed' })

        return false
      }
      if (!canGenerate) {publish({ status: 'idle' })}

      return canGenerate
    }

    const run = async (): Promise<void> => {
      if (!await shouldGenerate()) {return}

      for (let attempt = 0; attempt <= RETRY_DELAYS.length && current; attempt += 1) {
        try {
          const result = await pluginRest<NextPromptResponse>('next-prompt', '/generate', {
            method: 'POST', timeoutMs: 90_000,
            body: { session_id: sessionId, messages: context, fresh_after: freshAfter }
          })

          if (!current || settle(result)) {return}
          if (failed(result, freshAfter)) {break}
          if (result.status === 'pending' && fresh(result.timestamp, freshAfter)) {
            const status = await pollCached()

            if (status === 'settled') {return}
            if (status === 'failed') {break}
          }
        } catch {
          // Retry transient transport errors; explicit backend failure gets a button.
        }

        const delay = RETRY_DELAYS[attempt]

        if (!current || delay === undefined) {break}
        await sleep(delay)
      }

      publish({ status: 'failed' })
    }

    publish({ status: sessionIds.length ? 'loading' : 'idle' })

    if (sessionIds.length > 0) {void run()}

    return () => {
      current = false

      if (timer !== undefined) {clearTimeout(timer)}
    }
  }, [contextKey, fallbackSessionId, freshAfter, retryAttempt, sessionId, turn])

  return {
    result: result.status,
    retry: () => {
      setReply({ turn, result: { status: 'loading' } })
      setManual(previous => ({ turn, attempt: previous.turn === turn ? previous.attempt + 1 : 1 }))
    },
    retrying: retryAttempt > 0,
    suggestions: result.status === 'ready' ? result.suggestions : NO_SUGGESTIONS
  }
}
