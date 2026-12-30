import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/im-fell-english/400.css'
import '@fontsource/im-fell-english/400-italic.css'
import { accountApi, readLink } from './components/accountApi'
import { App } from './components/App'
import { docStore } from './components/docStore'
import { recoverAutosave } from './components/useAccount'
import { browserStorage } from './components/useAutosave'
import { bootAccount, type AccountBoot } from './core/accountSync'
import './style.css'

const root = createRoot(document.getElementById('root')!)

const start = (boot: AccountBoot | null) =>
  root.render(
    <StrictMode>
      <App boot={boot} />
    </StrictMode>,
  )

// O último mapa desta aba é de uma conta: decide qual versão abrir antes de montar, para nunca trocar o mapa debaixo de
// uma edição. Qualquer falha, ou demora além do razoável, cai no autosave.
const link = readLink()
if (link) {
  root.render(
    <p className="boot" role="status">
      Abrindo seu mapa…
    </p>,
  )
  const tooLong = new Promise<null>((resolve) => setTimeout(resolve, 10_000, null))
  const opening = bootAccount(link, accountApi, docStore).then((boot) =>
    recoverAutosave(boot, link, docStore, browserStorage()).catch(() => boot),
  )
  void Promise.race([opening, tooLong])
    .catch(() => null)
    .then(start)
} else start(null)
