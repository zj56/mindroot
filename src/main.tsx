import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './ui/App'
import { installLoginLinkHandler } from './io/loginLink'
import { startPwa } from './io/pwa'
import { startJsonMirror } from './io/storage'
import { installNoSuggest } from './ui/noSuggest'
import './styles/index.css'

installNoSuggest()
installLoginLinkHandler()
startPwa()
startJsonMirror()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
