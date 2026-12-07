import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { USE_MOCKS } from './api/hooks'

// Tells browser checks (frontend/e2e) that nothing they click reaches a real backend.
if (USE_MOCKS) (window as unknown as { __WALLET_MOCKS__?: boolean }).__WALLET_MOCKS__ = true

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
