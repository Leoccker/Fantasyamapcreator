import { AutosaveInfo, FileActions, type AutosaveProps, type FileActionsProps } from './FileActions'
import { LiveSyncControl } from './LiveSyncControl'
import { StatusMessage, type Status } from './StatusMessage'
import type { LiveSyncController } from './useLiveSync'

type Props = FileActionsProps &
  AutosaveProps & {
    canUndo: boolean
    canRedo: boolean
    onUndo(): void
    onRedo(): void
    status: Status
    live: LiveSyncController
    onPushLive(): void
  }

const SHORTCUTS = [
  'Roda do mouse: zoom',
  'Espaço + arrastar ou botão do meio: mover',
  'Selecionar: clique escolhe, arrastar move marcadores e rótulos',
  'Régua: clique para somar trechos ou arraste para medir direto; botão direito ou Esc limpa, Backspace desfaz o último ponto',
  'Estrada: clique pontos para traçar pelo menor custo; Enter ou duplo clique conclui, Backspace desfaz ponto, Esc ou botão direito cancela',
  'Rio: clique na nascente e pontos até a foz (ou modo Apagar para remover); Enter ou duplo clique conclui escoando até a foz',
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
  status,
  live,
  onPushLive,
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
      </div>
      <StatusMessage status={status} />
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
