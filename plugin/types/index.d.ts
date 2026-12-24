// Claude requires this contract to stand alone. The atom and port check
// compatibility with the shared ViewState in both directions.
export type Screen = 'queries' | 'schema' | 'editor' | 'connections' | 'pins' | 'results' | 'settings' | 'security' | 'credentials' | 'audit' | 'activity' | 'approvals'
export type Position = { selectedId: string | null; focus: 'list' | 'detail' | 'draft'; scroll: number; detailScroll: number }
export type ManagedView = Position & {
  launcher?: { at: number; target?: string; editing?: string; fields?: Record<string, string> }
  width: number
  height: number
  screen: Screen
  items: Partial<Record<Screen, readonly { id: string; name: string; revision?: number; summary?: string; details?: readonly string[] }[]>>
  positions: Partial<Record<Screen, Position>>
  returnTo: Screen | null
  draft: string
  pendingCount: number
}

declare module 'claude-code' {
  interface PluginState {
    argos: {
      managed: ManagedView
      /** The theme and what the terminal can show, read when a session starts and when the pane opens. */
      look: { theme: string | null; depth: 'full' | '256' | 'basic'; canScroll: boolean }
      popup: { id: string; name: string; summary: string; deadline?: number; more: number; now: number } | null
    }
  }
}
