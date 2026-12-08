import { createContext } from 'react'

import type { SessionInfo } from '@/hermes'

export const PortalSessionSelection = createContext<null | {
  busy: boolean
  ids: ReadonlyMap<string, SessionInfo>
  toggle: (row: SessionInfo) => void
}>(null)
