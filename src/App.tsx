import { useSyncExternalStore } from 'react'
import type { ImportManager } from './application/sources/ImportManager.ts'
import { SOURCE_ROLES } from './domain/sources/sourceRole.ts'
import { browserImportFile } from './infrastructure/files/browserImportFile.ts'
import { DEFAULT_IMPORT_LIMITS } from './domain/spreadsheet/limits.ts'
import CompetencePanel from './ui/competence/CompetencePanel.tsx'
import SourceCard from './ui/import/SourceCard.tsx'
import { countSession, formatBytes, formatCount, SOURCE_LABELS } from './ui/import/importPresentation.ts'
import notices from '../THIRD_PARTY_NOTICES.md?raw'
import sheetJsLicense from '../licenses/SheetJS-Apache-2.0.txt?raw'
import reactLicense from '../node_modules/react/LICENSE?raw'
import reactDomLicense from '../node_modules/react-dom/LICENSE?raw'

interface Props {
  readonly manager: ImportManager
}

export default function App({ manager }: Props) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot, manager.getSnapshot)
  const totals = countSession(snapshot)
  const busy = snapshot.activeRole !== null
  const hasSession = SOURCE_ROLES.some((role) => {
    const source = snapshot.sources[role]
    return source.committed !== null || source.attempt.kind !== 'idle'
  })

  function reset() {
    if (window.confirm('Limpar todas as bases e diagnósticos desta sessão? Uma importação em andamento será cancelada.')) {
      manager.reset()
      manager.dispose()
    }
  }

  return (
    <div className="shell" onDragOver={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}>
      <a className="skip-link" href="#main-content">Ir para o conteúdo</a>
      <aside className="side">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">WF</span>
          <div><b>Workforce</b><small>Planning</small></div>
        </div>
        <nav aria-label="Etapas da aplicação" className="navigation">
          <div className="nav-group">Planejamento</div>
          <a href="#main-content" className="nav-btn on" aria-current="page">
            <span className="nav-icon" aria-hidden="true">↑</span> Importação
          </a>
          <button className="nav-btn" type="button" disabled>
            <span className="nav-icon" aria-hidden="true">▦</span> Pivot Months
          </button>
        </nav>
        <div className="side-footer"><span className="offline-dot" /> Processamento local</div>
      </aside>

      <main className="main" id="main-content">
        <header className="top">
          <div className="crumb"><span>Workforce Planning</span><b>Importação</b></div>
          <span className="local-tag"><span className="offline-dot" /> Modo offline</span>
          <span className="avatar" aria-hidden="true">WF</span>
        </header>

        <div className="content">
          <section className="hero" aria-labelledby="import-title">
            <div className="hero-text">
              <h1 id="import-title">Importação mensal</h1>
              <p>Importe as quatro bases de origem para preparar os dados do planejamento. A leitura e a validação acontecem neste navegador.</p>
            </div>
            <div className="hero-readiness">
              <strong>{snapshot.readyCount}<span>/{SOURCE_ROLES.length}</span></strong>
              <span>Fontes importadas</span>
            </div>
          </section>

          <div className="split">
            <section className="panel sources-panel" aria-labelledby="sources-title">
              <div className="section-head">
                <div>
                  <h2 id="sources-title">Bases de origem</h2>
                  <p className="muted">Arquivos XLS ou XLSX · até {formatBytes(DEFAULT_IMPORT_LIMITS.maxFileBytes)} por arquivo</p>
                </div>
                <button className="btn btn-danger" type="button" disabled={!hasSession} onClick={reset}>Limpar sessão</button>
              </div>
              <div className="source-list">
                {SOURCE_ROLES.map((role) => (
                  <SourceCard key={role + '-' + snapshot.generation} source={snapshot.sources[role]} busy={busy}
                    onImport={(file) => manager.importSource(role, browserImportFile(file))}
                    onCancel={() => { manager.cancel(role) }}
                    onRemove={() => { manager.remove(role) }}
                  />
                ))}
              </div>
            </section>

            <div className="right-column">
              <section className="panel session-panel" aria-labelledby="summary-title">
                <h2 id="summary-title">Resumo da sessão</h2>
                <div className="readiness">
                  <b>{snapshot.readyCount} de {SOURCE_ROLES.length} fontes</b>
                  <progress value={snapshot.readyCount} max={SOURCE_ROLES.length} aria-label="Fontes importadas" />
                  <p className="muted" role="status">
                    {snapshot.activeRole !== null
                      ? 'Processando ' + SOURCE_LABELS[snapshot.activeRole] + '…'
                      : snapshot.readyCount === SOURCE_ROLES.length
                        ? 'Todas as fontes estão carregadas.'
                        : 'Importe as bases restantes.'}
                  </p>
                </div>
                <dl className="summary-grid">
                  <div><dt>Registros lidos</dt><dd>{formatCount(totals.read)}</dd></div>
                  <div><dt>Registros retidos</dt><dd>{formatCount(totals.retained)}</dd></div>
                  <div><dt>Rejeitados</dt><dd className={totals.rejected ? 'text-error' : ''}>{formatCount(totals.rejected)}</dd></div>
                  <div><dt>Avisos</dt><dd className={totals.warnings ? 'text-warning' : ''}>{formatCount(totals.warnings)}</dd></div>
                </dl>
                <div className="memory-row"><span>Memória estimada das bases</span><strong>{formatBytes(snapshot.totalStoreBytes)}</strong></div>
                <p className="muted small">Contagem das bases importadas, não de profissionais únicos. A estimativa não mede a memória total do navegador.</p>
              </section>

              <CompetencePanel manager={manager} snapshot={snapshot} />

              <section className="panel next-panel" aria-labelledby="next-title">
                <h2 id="next-title">Pivot Months</h2>
                <p>As fontes importadas ficam disponíveis para a consolidação. O cálculo e a visualização do relatório serão habilitados na próxima etapa.</p>
                <button className="btn btn-primary" type="button" disabled>Consolidar bases</button>
              </section>

              <section className="panel privacy-panel" aria-labelledby="privacy-title">
                <h2 id="privacy-title">Sessão local</h2>
                <p>Os dados permanecem na memória durante a sessão. Nenhum arquivo é enviado a um servidor. Ao limpar ou recarregar a página, as bases são descartadas.</p>
                <details className="license-details">
                  <summary>Licenças de terceiros</summary>
                  <pre>{notices}</pre>
                  <h3>SheetJS · Apache 2.0</h3><pre>{sheetJsLicense}</pre>
                  <h3>React</h3><pre>{reactLicense}</pre>
                  <h3>React DOM</h3><pre>{reactDomLicense}</pre>
                </details>
              </section>
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
