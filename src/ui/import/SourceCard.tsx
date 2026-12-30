import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import type { SourceSnapshot, SourceAttempt } from '../../application/sources/SourceRegistry.ts'
import type { IssueSummary } from '../../application/import/analyzeSource.ts'
import type { ImportIssue } from '../../domain/spreadsheet/types.ts'
import { countSource, formatBytes, formatCount, formatName, issueLabel, presentSource, SOURCE_LABELS, TABLE_LABELS } from './importPresentation.ts'

interface Props {
  readonly source: SourceSnapshot
  readonly busy: boolean
  readonly onImport: (file: File) => Promise<unknown>
  readonly onCancel: () => void
  readonly onRemove: () => void
}

function IssueSample({ issue }: { readonly issue: ImportIssue }) {
  const where = [
    issue.sheet && 'Aba: ' + issue.sheet,
    issue.table && 'Tabela: ' + (TABLE_LABELS[issue.table] ?? issue.table),
    issue.row !== undefined && 'Linha: ' + issue.row,
    issue.column && 'Coluna: ' + issue.column,
  ].filter(Boolean).join(' · ')
  return (
    <li>
      <span>{issue.message}</span>
      {where && <small>{where}</small>}
      {issue.relatedRows && issue.relatedRows.length > 0 && (
        <small>Linhas relacionadas: {issue.relatedRows.slice(0, 8).join(', ')}{issue.relatedRows.length > 8 ? '…' : ''} ({formatCount(issue.relatedRows.length)})</small>
      )}
    </li>
  )
}

function IssueList({ diagnostics, extra = [] }: {
  readonly diagnostics: readonly IssueSummary[]
  readonly extra?: readonly ImportIssue[]
}) {
  if (!diagnostics.length && !extra.length) return null
  return (
    <div className="diagnostics">
      {diagnostics.map((group) => (
        <div className="diagnostic-group" key={group.code}>
          <strong>{issueLabel(group.code)} · {formatCount(group.count)}</strong>
          {group.samples.length > 0 && <ul>{group.samples.map((issue, index) => <IssueSample key={index} issue={issue} />)}</ul>}
        </div>
      ))}
      {extra.length > 0 && (
        <ul>{extra.map((issue, index) => (
          <li key={index} className="extra-issue">
            <strong>{issueLabel(issue.code)} ({issue.code})</strong>
            <ul><IssueSample issue={issue} /></ul>
          </li>
        ))}</ul>
      )}
    </div>
  )
}

function AttemptNotice({ attempt, hasCommitted }: { readonly attempt: SourceAttempt; readonly hasCommitted: boolean }) {
  if (attempt.kind === 'idle' || attempt.kind === 'running') return null
  const failed = attempt.kind === 'failed'
  return (
    <div className={'attempt-notice ' + (failed ? 'attempt-error' : '')}>
      <p role={failed ? 'alert' : 'status'}>
        <strong>{failed ? 'Falha na última tentativa' : 'Última tentativa cancelada'}:</strong> {attempt.fileName}.
        {hasCommitted && ' A base anterior foi mantida.'}
      </p>
      {attempt.kind === 'failed' && (
        <details>
          <summary>Ver diagnóstico da tentativa</summary>
          <IssueList diagnostics={attempt.diagnostics} extra={attempt.issues.filter((issue) => !attempt.diagnostics.some((group) => group.code === issue.code))} />
        </details>
      )}
    </div>
  )
}

export default function SourceCard({ source, busy, onImport, onCancel, onRemove }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [inputError, setInputError] = useState<string | null>(null)
  const label = SOURCE_LABELS[source.role]
  const status = presentSource(source)
  const committed = source.committed
  const running = source.attempt.kind === 'running'
  const counts = countSource(committed)

  function select(file: File) {
    if (busy) {
      setInputError('Aguarde ou cancele a importação em andamento.')
      return
    }
    setInputError(null)
    void onImport(file).catch(() => setInputError('Não foi possível iniciar a importação. Tente novamente.'))
  }

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) select(file)
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setDragging(false)
    const { files } = event.dataTransfer
    if (files.length !== 1) {
      if (files.length > 1) setInputError('Selecione um arquivo por base.')
      return
    }
    const file = files[0]
    if (file) select(file)
  }

  return (
    <article
      className={['source-file', dragging && !busy ? 'dragging' : '', running ? 'source-running' : ''].filter(Boolean).join(' ')}
      aria-labelledby={'source-' + source.role}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
        if (!busy) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="file-top">
        <div className={'file-icon' + (committed ? ' file-loaded' : '')} aria-hidden="true">
          {committed ? '✓' : <span className="sheet-icon"><i /><i /><i /></span>}
        </div>
        <div className="file-name">
          <h3 id={'source-' + source.role}>{label}</h3>
          {committed ? (
            <p className="file-caption" title={committed.fileName}>
              {committed.fileName} <span>· {formatBytes(committed.fileBytes)}</span>
            </p>
          ) : <p className="file-caption">Arraste o arquivo XLS ou XLSX</p>}
        </div>
        <span className={'status-pill tone-' + status.tone} aria-live="polite">{status.label}</span>
      </div>

      {committed && (
        <div className="file-statistics">
          <span><b>{formatCount(counts.retained)}</b> registros retidos</span>
          {counts.rejected > 0 && <span className="text-error">{formatCount(counts.rejected)} rejeitados</span>}
          {counts.warnings > 0 && <span className="text-warning">{formatCount(counts.warnings)} avisos</span>}
        </div>
      )}

      {source.attempt.kind === 'running' && (
        <div className="import-activity">
          <p>{source.attempt.fileName}{committed && ' · base anterior preservada'}</p>
          <progress aria-label={'Processamento de ' + label} />
        </div>
      )}

      <div className="file-actions">
        <input ref={input} hidden type="file" accept=".xls,.xlsx" onChange={onChange} disabled={busy} />
        {running ? (
          <button className="btn" type="button" onClick={onCancel} aria-label={'Cancelar importação de ' + label}>Cancelar</button>
        ) : (
          <button className="btn" type="button" disabled={busy} onClick={() => input.current?.click()}
            aria-label={(committed ? 'Trocar ' : 'Selecionar ') + label}>
            {committed ? 'Trocar arquivo' : 'Selecionar arquivo'}
          </button>
        )}
        {(committed || (!running && source.attempt.kind !== 'idle')) && (
          <button className="btn btn-subtle" type="button" onClick={() => { setInputError(null); onRemove() }}
            aria-label={(committed ? 'Remover ' : 'Limpar ') + label}>
            {committed ? 'Remover' : 'Limpar'}
          </button>
        )}
      </div>

      {inputError && <p className="text-error input-error" role="alert">{inputError}</p>}
      <AttemptNotice attempt={source.attempt} hasCommitted={committed !== null} />

      {committed && (
        <details className="source-details">
          <summary>Detalhes da base importada</summary>
          <div className="source-meta">
            <span>Formato: <b>{formatName(committed.summary.format)}</b></span>
            <span>Revisão: <b>{committed.revision}</b></span>
            <span>Memória estimada: <b>{formatBytes(committed.storeBytes)}</b></span>
          </div>
          {committed.summary.tables.map((table) => (
            <div className="table-summary" key={table.tableId}>
              <strong>{TABLE_LABELS[table.tableId] ?? table.tableId}</strong>
              <small>Aba: {table.sheetName}</small>
              <small>{formatCount(table.recordsRead)} lidos · {formatCount(table.recordsRetained)} retidos · {formatCount(table.recordsRejected)} rejeitados · {formatCount(table.warningOccurrences)} avisos</small>
              <small>Checksum: <code>{table.outputChecksum}</code></small>
            </div>
          ))}
          <IssueList diagnostics={committed.summary.issues} />
        </details>
      )}
    </article>
  )
}
