import { useStore } from '@nanostores/react'
import { useEffect } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { donutFor, type LimitTone } from '@/app/chat/usage-limits-model'
import { UsageLimitsPanel } from '@/app/chat/usage-limits-panel'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { $webappBuildStatus } from '@/lib/browser-bundle-freshness'
import { cn } from '@/lib/utils'
import { $usageLimits, loadUsageLimits } from '@/store/usage-limits'

const R = 14
const C = 2 * Math.PI * R

const TONE_STROKE: Record<LimitTone, string> = {
  ok: 'stroke-emerald-500',
  notice: 'stroke-amber-500',
  warn: 'stroke-destructive'
}

/**
 * A small donut beside the model pill: the arc is how much of the CURRENT provider's tightest
 * window is left, colored green → amber (≤20%) → red (≤10%). Click for every provider's windows,
 * reset times and API-key balances. A dashed ring keeps the same slot and opens the panel
 * even when the current provider has no data or the request failed.
 */
export function UsageDonut({ disabled, provider: snapshotProvider }: { disabled?: boolean; provider: string }) {
  const { composer: copy } = useI18n().t
  const state = useStore($usageLimits)
  const build = useStore($webappBuildStatus)
  // Use the document's entry, not the server's reported entry: an installed tab may be older.
  const shortBuild = build?.loaded.match(/^index-([\w-]{4})[\w-]*\.js$/)?.[1]
  // The model pill falls back to the live session provider when the chat-bar snapshot has none yet;
  // the donut must resolve the same provider or it vanishes exactly when the pill still shows one.
  const viewProvider = useStore(useSessionView().$provider)
  const provider = (snapshotProvider || viewProvider || '').trim()

  useEffect(() => {
    void loadUsageLimits()
  }, [provider])

  const donut = state.status === 'ready' && provider ? donutFor(state.providers, provider) : null

  const pending = state.status === 'idle' || state.status === 'loading'
  const detail = donut?.label ?? (pending ? copy.usageLimitsLoading : null) ??
    (state.status === 'error' ? copy.usageLimitsError : null)
  const label = [
    detail ? `${copy.usageLimits}: ${detail}` : copy.usageLimits,
    build && `${copy.webappBuildLoaded}: ${build.loaded}`,
    build?.updateAvailable && copy.webappBuildUpdate
  ].filter(Boolean).join(' · ')

  return (
    <Popover>
      <Tip label={build ? label : detail ?? copy.usageLimits} side="top">
        <PopoverTrigger asChild>
          <Button
            aria-label={label}
            className="relative size-(--composer-control-size) shrink-0 rounded-md p-0 text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover)"
            data-testid="usage-donut"
            disabled={disabled}
            type="button"
            variant="ghost"
          >
            <UsageRing donut={donut} shortBuild={shortBuild} />
            {build?.updateAvailable && <span aria-hidden className="absolute top-0 right-0 size-1.5 rounded-full bg-amber-500" />}
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="max-h-[70vh] w-72 overflow-y-auto p-2.5 text-xs" side="top" sideOffset={8}>
        <UsageLimitsPanel />
      </PopoverContent>
    </Popover>
  )
}

function UsageRing({ donut, shortBuild }: { donut: ReturnType<typeof donutFor>; shortBuild?: string }) {
  const strokeWidth = shortBuild ? 2 : 4

  return (
    <svg aria-hidden className={shortBuild ? 'size-8' : 'size-4'} viewBox="0 0 32 32">
      <circle
        className={cn('stroke-current', donut ? 'opacity-20' : 'opacity-40')}
        cx="16" cy="16" fill="none" r={R}
        strokeDasharray={donut ? undefined : '4 4'} strokeWidth={strokeWidth}
      />
      {donut && (
        <circle
          className={cn('transition-[stroke-dasharray]', TONE_STROKE[donut.tone])}
          cx="16" cy="16" fill="none" r={R}
          strokeDasharray={`${C * (donut.fraction ?? 1)} ${C}`}
          strokeLinecap="round" strokeWidth={strokeWidth} transform="rotate(-90 16 16)"
        />
      )}
      {shortBuild && (
        <text className="fill-foreground font-mono font-semibold" data-testid="usage-donut-build"
          fontSize="9" textAnchor="middle" x="16" y="19">{shortBuild}</text>
      )}
    </svg>
  )
}
