import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './editor.css'
import { EditorFrame } from './frame'

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <EditorFrame />
  </StrictMode>,
)
