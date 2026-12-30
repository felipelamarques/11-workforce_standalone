import { useEffect, useRef, useState } from 'react'
import type { ImportManager } from '../../application/sources/ImportManager.ts'
import { consolidateSession } from '../../application/consolidation/consolidateSession.ts'
import type { ConsolidationConfig } from '../../application/consolidation/consolidationConfig.ts'
import type { ConsolidationResult } from '../../application/consolidation/consolidate.ts'
import { MONTH_COLUMNS, MONTH_FIELDS, monthLabels } from '../../application/consolidation/monthColumns.ts'
import { formatCount } from '../import/importPresentation.ts'

interface Props {
  manager: ImportManager
  month: string
  revision: string
  confirmed: boolean
  busy: boolean
  config: ConsolidationConfig
}
const numberFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 })
const percentFormat = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 })

export default function ConsolidationPanel({ manager, month, revision, confirmed, busy, config }: Props) {
  const [result, setResult] = useState<ConsolidationResult | null>(null)
  const [running, setRunning] = useState(false)
  const [message, setMessage] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => { active.current?.abort(); active.current = null }, [])
  async function run() {
    if (!confirmed || busy || active.current) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    setMessage('')
    setResult(null)
    try {
      const next = await consolidateSession(manager, month, revision, config, controller.signal)
      if (active.current === controller && !controller.signal.aborted) setResult(next)
    } catch (error) {
      if (active.current === controller) setMessage(controller.signal.aborted ? 'Consolidação cancelada.' :
        error instanceof Error ? error.message : 'Falha na consolidação.')
    } finally {
      if (active.current === controller) { active.current = null; setRunning(false) }
    }
  }
  return <section className="panel next-panel" aria-labelledby="next-title">
    <h2 id="next-title">Consolidação mensal</h2>
    <p>{confirmed ? 'Consolide as bases da competência confirmada.' : 'Confirme uma competência comum para consolidar.'}</p>
    <button className="btn btn-primary" type="button" disabled={!confirmed || busy || running} onClick={() => { void run() }}>Consolidar bases</button>
    {running && <><progress aria-label="Consolidação em andamento" /><button type="button" className="btn" onClick={() => active.current?.abort()}>Cancelar consolidação</button></>}
    {message && <p role="status">{message}</p>}
    {result && <div aria-live="polite">
      <p><b>{formatCount(result.store.length)} registros</b> · {MONTH_FIELDS.length} colunas · {numberFormat.format(result.elapsedMs / 1000)} s</p>
      <p className="small">Checksum: <code>{result.outputChecksum}</code></p>
      <dl className="consolidation-summary">
        <div><dt>Sem área no De-Para</dt><dd>{formatCount(result.diagnostics.unmappedAreaRows)}</dd></div>
        <div><dt>Sem registro de disponibilidade</dt><dd>{formatCount(result.diagnostics.noAvailabilityRows)}</dd></div>
        <div><dt>Sem IC mapeado em alocação</dt><dd>{formatCount(result.diagnostics.noInternalCodeRows)}</dd></div>
        <div><dt>Duplicatas exatas descartadas</dt><dd>{formatCount(result.diagnostics.exactDuplicateOverviewRows + result.diagnostics.exactDuplicateAllocationRows + result.diagnostics.exactDuplicateAvailabilityRows)}</dd></div>
        <div><dt>Outros ICs negativos</dt><dd>{formatCount(result.diagnostics.negativeOtherInternalRows)}</dd></div>
        <div><dt>Visão Geral fora da competência</dt><dd>{formatCount(result.diagnostics.overviewOutsideMonth)}</dd></div>
        <div><dt>ICs com horas e matrícula identificadas</dt><dd>{formatCount(result.diagnostics.allocationMatched)}</dd></div>
        <div><dt>Matrículas de disponibilidade sem Visão Geral</dt><dd>{formatCount(result.diagnostics.availabilityWithoutOverview)}</dd></div>
        <div><dt>Matrículas com IC sem Visão Geral</dt><dd>{formatCount(result.diagnostics.allocationWithoutOverview)}</dd></div>
      </dl>
      {result.diagnostics.overviewUnresolved > 0 && <p className="text-warning">Visão Geral: {formatCount(result.diagnostics.overviewUnresolved)} registros sem competência inequívoca permanecem na origem e não foram consolidados.</p>}
      {result.diagnostics.exactDuplicateOverviewRows + result.diagnostics.exactDuplicateAllocationRows + result.diagnostics.exactDuplicateAvailabilityRows > 0 &&
        <p className="text-warning">Duplicatas exatamente iguais foram desconsideradas: Visão Geral {formatCount(result.diagnostics.exactDuplicateOverviewRows)}, Alocação {formatCount(result.diagnostics.exactDuplicateAllocationRows)} e Disponibilidade {formatCount(result.diagnostics.exactDuplicateAvailabilityRows)}.</p>}
      {result.diagnostics.repeatedEmployeeMonthRows > 0 && <p className="text-warning">Visão Geral: {formatCount(result.diagnostics.repeatedEmployeeMonthRows)} linhas distintas da mesma matrícula foram mantidas e cruzadas pelo respectivo período.</p>}
      {result.diagnostics.overlappingEmployeeDateRanges > 0 && <p className="text-warning">Visão Geral: {formatCount(result.diagnostics.overlappingEmployeeDateRanges)} pares de períodos da mesma matrícula se sobrepõem. Registros foram mantidos; confira os totais complementares.</p>}
      {result.diagnostics.negativeOtherInternalRows > 0 && <p className="text-warning">Outros ICs ficou negativo em {formatCount(result.diagnostics.negativeOtherInternalRows)} registros porque a soma das categorias mapeadas excede as Horas programadas IC. Os valores foram preservados.</p>}
      {result.diagnostics.overviewMissingId > 0 && <p className="text-warning">Visão Geral: {formatCount(result.diagnostics.overviewMissingId)} registros sem matrícula, mantidos sem cruzamento.</p>}
      {(result.diagnostics.allocationMissingDate + result.diagnostics.availabilityMissingDate + result.diagnostics.allocationMissingKeyOrHours + result.diagnostics.availabilityMissingKeyOrHours > 0) &&
        <p className="text-warning">Alocação e Disponibilidade possuem registros com datas, chaves ou valores ausentes. Confira os diagnósticos de importação.</p>}
      <details><summary>Prévia da base mensal (até 10 registros)</summary>
        <div className="consolidation-table-wrap"><table className="competence-table">
          <thead><tr>{monthLabels(config).map((label, i) => <th scope="col" key={MONTH_FIELDS[i]}>{label}</th>)}</tr></thead>
          <tbody>{Array.from({ length: Math.min(10, result.store.length) }, (_, row) => <tr key={row}>
            {MONTH_COLUMNS.map((column, index) => {
              const value = result.store.valueAt(index, row)
              return <td key={column.field}>{typeof value === 'number' ? (column.type === 'ratio' ? percentFormat : numberFormat).format(value) : value ?? '—'}</td>
            })}
          </tr>)}</tbody>
        </table></div>
      </details>
      <p className="muted small">Pivot e exportação serão disponibilizados nas próximas etapas.</p>
    </div>}
  </section>
}
