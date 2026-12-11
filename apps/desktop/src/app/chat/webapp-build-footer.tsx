import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { useI18n } from '@/i18n'
import { $webappBuildStatus } from '@/lib/browser-bundle-freshness'

export function WebappBuildFooter() {
  const { composer: copy } = useI18n().t
  const build = useStore($webappBuildStatus)
  const [blocked, setBlocked] = useState<'unsafe' | 'cooldown' | null>(null)
  if (!build) {
    return null
  }

  return (
    <footer className="mt-2 grid gap-1 border-t border-border/50 pt-2 text-xs text-muted-foreground">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <dt>{copy.webappBuildLoaded}</dt>
        <dd className="select-text break-all text-right font-mono">{build.loaded}</dd>
        <dt>{copy.webappBuildPublished}</dt>
        <dd className="select-text break-all text-right font-mono">
          {build.published ?? (build.checked ? copy.webappBuildUnknown : copy.webappBuildChecking)}
        </dd>
      </dl>
      {build.updateAvailable && (
        <>
          <p className="font-medium text-foreground" role="status">{copy.webappBuildUpdate}</p>
          <button
            className="min-h-9 rounded border border-border px-2 text-foreground hover:bg-muted"
            onClick={() => {
              const result = build.reload()
              setBlocked(result === 'unsafe' || result === 'cooldown' ? result : null)
            }}
            type="button"
          >
            {copy.webappBuildReload}
          </button>
          {blocked && <p role="status">{blocked === 'unsafe' ? copy.webappBuildReloadUnsafe : copy.webappBuildReloadCooldown}</p>}
        </>
      )}
    </footer>
  )
}