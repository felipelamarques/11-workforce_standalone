import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ImportManager } from './application/sources/ImportManager.ts'
import { createSourceImportPort } from './infrastructure/worker/createImportClient.ts'

import type { ConsolidationConfig } from './application/consolidation/consolidationConfig.ts'
import type { SourceContracts } from './application/sources/sourceContracts.ts'

declare const __LOCAL_CONTRACTS__: SourceContracts | undefined
declare const __LOCAL_CONSOLIDATION__: ConsolidationConfig | undefined

// One session owner outside React; StrictMode never constructs a second Worker.
const manager = new ImportManager(createSourceImportPort(), __LOCAL_CONTRACTS__)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App manager={manager} consolidationConfig={__LOCAL_CONSOLIDATION__} />
  </StrictMode>,
)
