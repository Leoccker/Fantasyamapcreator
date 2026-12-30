import { AccountMenu } from './AccountMenu'
import { AutosaveInfo, FileActions, type AutosaveProps, type FileActionsProps } from './FileActions'
import { LiveSyncControl } from './LiveSyncControl'
import { StatusMessage, type Status } from './StatusMessage'
import type { AccountController } from './useAccount'
import type { LiveSyncController } from './useLiveSync'

export interface TopBarSubmapItem {
  id: string
  label: string
  sizeText: string
  descendantCount: number
}

export interface TopBarCityItem {
  markerId: number
  name: string
  sizeLabel: string
  iconicCount: number
}

type Props = FileActionsProps &
  AutosaveProps & {
    canUndo: boolean
    canRedo: boolean
    onUndo(): void
    onRedo(): void
    parentDepth: number
    parentLabel?: string
    onReturnToParent(): void
    childSubmaps: readonly TopBarSubmapItem[]
    onOpenSubmap(id: string): void
    onDeleteSubmap(id: string): void
    cities?: readonly TopBarCityItem[]
    onOpenCity?(markerId: number): void
    onDeleteCity?(markerId: number): void
    status: Status
    live: LiveSyncController
    onPushLive(): void
    account?: AccountController
  }

const SHORTCUTS = [
  'Roda do mouse: zoom',
  'Zoom no submapa: dar zoom sobre a área de um submapa faz ele aparecer e entra nele automaticamente; dar zoom out volta ao mapa pai (dá para desligar em Configurações)',
  'Espaço + arrastar ou botão do meio: mover',
  'Selecionar: clique escolhe, arrastar move marcadores e rótulos',
  'Régua: clique para somar trechos ou arraste para medir direto; botão direito ou Esc limpa, Backspace desfaz o último ponto',
  'Estrada: clique pontos para traçar pelo menor custo; Enter ou duplo clique conclui, Backspace desfaz ponto, Esc ou botão direito cancela',
  'Rio: clique na nascente e pontos até a foz (ou modo Apagar para remover); Enter ou duplo clique conclui escoando até a foz',
  'Submapa: arraste para recortar uma região (ou clique em “Criar submapa” num reino); Enter gera, Esc ou botão direito limpa',
  'Pintar bioma: botão direito ou Shift + arrastar apaga a pintura e volta ao bioma do clima',
  'Pintar reino: botão direito ou Shift + arrastar tira células do reino escolhido (vão para o reino vizinho, ou ficam sem dono)',
  'Com o mapa focado: setas movem, + e − dão zoom, 0 volta ao mapa inteiro, Esc cancela, Delete apaga o marcador, rótulo, rota ou rio selecionado',
  'Ctrl+Z desfaz, Ctrl+Shift+Z ou Ctrl+Y refaz',
  'Pincéis e marcadores precisam de mouse, caneta ou toque.',
]

/** Always visible: files, undo/redo, the status line (the app's live region: keep it mounted) and the help menus. */
export function TopBar({
  onExportPng,
  onExportSvg,
  onExportJson,
  onExportGazetteer,
  onImport,
  autosave,
  onClearSaved,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  parentDepth,
  parentLabel,
  onReturnToParent,
  childSubmaps,
  onOpenSubmap,
  onDeleteSubmap,
  cities = [],
  onOpenCity,
  onDeleteCity,
  status,
  live,
  onPushLive,
  account,
}: Props) {
  return (
    <header className="topbar">
      <h1>Criador de Mapas</h1>
      <FileActions
        onExportPng={onExportPng}
        onExportSvg={onExportSvg}
        onExportJson={onExportJson}
        onExportGazetteer={onExportGazetteer}
        onImport={onImport}
      />
      <div className="row">
        <button type="button" disabled={!canUndo} onClick={onUndo} title="Ctrl+Z">
          Desfazer
        </button>
        <button type="button" disabled={!canRedo} onClick={onRedo} title="Ctrl+Shift+Z ou Ctrl+Y">
          Refazer
        </button>
        {parentDepth > 0 && (
          <button
            type="button"
            className="return-parent"
            onClick={onReturnToParent}
            aria-label={
              parentLabel
                ? `Voltar ao mapa pai: ${parentLabel}${parentDepth > 1 ? ` (${parentDepth} níveis)` : ''}`
                : 'Voltar ao mapa pai'
            }
            title={parentLabel ? `Voltar para: ${parentLabel}` : 'Voltar ao mapa pai'}
          >
            <span aria-hidden="true">← </span>
            {parentDepth > 1 ? `Voltar ao mapa pai (${parentDepth})` : 'Voltar ao mapa pai'}
          </button>
        )}
        {childSubmaps.length > 0 && (
          <details className="pop submaps-pop">
            <summary
              className="return-parent"
              aria-label={`Submapas (${childSubmaps.length})`}
              title="Abrir ou gerenciar submapas deste mapa"
            >
              Submapas ({childSubmaps.length})
            </summary>
            <ul className="pop-body submap-list">
              {childSubmaps.map((item) => (
                <li key={item.id} className="submap-item">
                  <button
                    type="button"
                    className="submap-open"
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open')
                      onOpenSubmap(item.id)
                    }}
                  >
                    <span>{item.label}</span>
                    <small>
                      {item.sizeText}
                      {item.descendantCount > 0 ? ` · +${item.descendantCount}` : ''}
                    </small>
                  </button>
                  <button
                    type="button"
                    className="submap-delete"
                    aria-label={`Excluir submapa ${item.label}`}
                    title="Excluir submapa da sessão"
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open')
                      onDeleteSubmap(item.id)
                    }}
                  >
                    Excluir
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {cities.length > 0 && onOpenCity && (
          <details className="pop submaps-pop">
            <summary
              className="return-parent"
              aria-label={`Cidades (${cities.length})`}
              title="Abrir ou gerenciar mapas de cidades salvos neste mapa"
            >
              Cidades ({cities.length})
            </summary>
            <ul className="pop-body submap-list">
              {cities.map((c) => (
                <li key={c.markerId} className="submap-item">
                  <button
                    type="button"
                    className="submap-open"
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open')
                      onOpenCity(c.markerId)
                    }}
                  >
                    <span>{c.name}</span>
                    <small>
                      {c.sizeLabel}
                      {c.iconicCount > 0 ? ` · ${c.iconicCount} icônico${c.iconicCount > 1 ? 's' : ''}` : ''}
                    </small>
                  </button>
                  {onDeleteCity && (
                    <button
                      type="button"
                      className="submap-delete"
                      aria-label={`Excluir mapa da cidade ${c.name}`}
                      title="Excluir mapa da cidade (mantém o marcador no mapa)"
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open')
                        onDeleteCity(c.markerId)
                      }}
                    >
                      Excluir
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <StatusMessage status={status} />
      {account && <AccountMenu account={account} />}
      <LiveSyncControl live={live} onPushCurrent={onPushLive} />
      <AutosaveInfo autosave={autosave} onClearSaved={onClearSaved} />
      <details className="pop">
        <summary aria-label="Atalhos do teclado" title="Atalhos do teclado">
          ?
        </summary>
        <ul className="pop-body shortcuts">
          {SHORTCUTS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </details>
    </header>
  )
}
