/**
 * `CapabilitiesView` / `ConnectorsTab` for the plugin SDK, loaded on first render.
 *
 * `sdk/index.ts` is on the boot path (the runtime plugin loader reads it
 * synchronously), so re-exporting the real components dragged the whole
 * Capabilities surface — 95 modules, ~590 KB minified — into every cold start,
 * even though the route itself is already lazy. These wrappers keep the plugin
 * contract (same names, same props, the `supportsFixedConnection` probe) and
 * pull the code in only when something actually renders them.
 */

import { type ComponentProps, lazy, Suspense } from 'react'

import type { CapabilitiesView as CapabilitiesViewImpl } from '@/app/capabilities'
import type { ConnectorsTab as ConnectorsTabImpl } from '@/app/capabilities/connectors/connectors-tab'
import { PageLoader } from '@/components/page-loader'

const LazyCapabilitiesView = lazy(async () => ({ default: (await import('@/app/capabilities')).CapabilitiesView }))

const LazyConnectorsTab = lazy(async () => ({
  default: (await import('@/app/capabilities/connectors/connectors-tab')).ConnectorsTab
}))

export function CapabilitiesView(props: ComponentProps<typeof CapabilitiesViewImpl>) {
  return (
    <Suspense fallback={<PageLoader />}>
      <LazyCapabilitiesView {...props} />
    </Suspense>
  )
}

// Plugins probe this before relying on `fixedConnection`; builds without it
// would route the pin to the active gateway. Mirrors app/capabilities/index.tsx.
CapabilitiesView.supportsFixedConnection = true as const

export function ConnectorsTab(props: ComponentProps<typeof ConnectorsTabImpl>) {
  return (
    <Suspense fallback={<PageLoader />}>
      <LazyConnectorsTab {...props} />
    </Suspense>
  )
}
