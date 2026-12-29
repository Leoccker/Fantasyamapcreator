import type { ReactNode } from 'react'

export interface SidebarProps {
  sidebar: boolean
  onSidebar(open: boolean): void
}

/** The left side panel. Its arrow hides it; while hidden, only the arrow stays, over the map's corner. */
export function Sidebar({ sidebar, onSidebar, children }: SidebarProps & { children: ReactNode }) {
  return (
    <aside className={sidebar ? 'sidebar' : 'sidebar closed'}>
      <button
        type="button"
        className="sidebar-toggle"
        aria-label="Barra lateral"
        aria-expanded={sidebar}
        aria-controls="sidebar"
        title={sidebar ? 'Ocultar barra lateral' : 'Mostrar barra lateral'}
        onClick={() => onSidebar(!sidebar)}
      >
        {sidebar ? '←' : '→'}
      </button>
      <div id="sidebar" className="panel" hidden={!sidebar}>
        {children}
      </div>
    </aside>
  )
}
