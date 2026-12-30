import { useMemo, useState } from 'react'
import ConsolidationPanel from '../consolidation/ConsolidationPanel.tsx'
import type { ConsolidationConfig } from '../../application/consolidation/consolidationConfig.ts'
import type { ImportManager } from '../../application/sources/ImportManager.ts'
import type { RegistrySnapshot } from '../../application/sources/SourceRegistry.ts'
import { commonMonths, competenceRevision, partialCoverage, scanCoverage, TEMPORAL_ROLES } from '../../application/competence/competence.ts'
import { SOURCE_LABELS, formatCount } from '../import/importPresentation.ts'

function monthLabel(month: string): string {
  return month.slice(5) + '/' + month.slice(0, 4)
}

export default function CompetencePanel({ manager, snapshot, config }: { manager: ImportManager; snapshot: RegistrySnapshot; config: ConsolidationConfig }) {
  const overview = manager.getStore('overview', 'overview')
  const allocation = manager.getStore('allocation', 'allocation')
  const availability = manager.getStore('availability', 'availability')
  const overviewCoverage = useMemo(() => scanCoverage(overview, 'overview'), [overview])
  const allocationCoverage = useMemo(() => scanCoverage(allocation, 'allocation'), [allocation])
  const availabilityCoverage = useMemo(() => scanCoverage(availability, 'availability'), [availability])
  const coverage = { overview: overviewCoverage, allocation: allocationCoverage, availability: availabilityCoverage }
  const eligible = commonMonths(coverage)
  const revision = competenceRevision(snapshot)
  const [selection, setSelection] = useState<{ revision: string; month: string; confirmed: boolean } | null>(null)
  const selected = selection?.revision === revision && eligible.includes(selection.month)
    ? selection.month : eligible.length === 1 ? eligible[0]! : ''
  const ready = snapshot.readyCount === 4 && snapshot.activeRole === null
  const confirmed = ready && selection?.revision === revision && selection.month === selected && selection.confirmed
  const months = [...new Set(TEMPORAL_ROLES.flatMap((role) => [...coverage[role].months.keys()]))].sort()
  return <>
  <section className="panel competence-panel" aria-labelledby="competence-title">
    <h2 id="competence-title">Competência do relatório</h2>
    <p className="muted small">Datas dos registros importados. De-Para universal.</p>
    {months.length > 0 && <details>
      <summary>Cobertura por fonte ({months.length} competências)</summary>
      <div className="competence-table-wrap"><table className="competence-table">
        <thead><tr><th scope="col">Mês</th>{TEMPORAL_ROLES.map((role) => <th key={role} scope="col">{SOURCE_LABELS[role]}</th>)}</tr></thead>
        <tbody>{months.map((month) => <tr key={month}><th scope="row">{monthLabel(month)}</th>{TEMPORAL_ROLES.map((role) => <td key={role}>{formatCount(coverage[role].months.get(month)?.rows ?? 0)}</td>)}</tr>)}</tbody>
      </table></div>
    </details>}
    {TEMPORAL_ROLES.map((role) => coverage[role].unresolvedRows > 0 && <p key={role} className="text-warning small">{SOURCE_LABELS[role]}: {formatCount(coverage[role].unresolvedRows)} registros sem competência mensal inequívoca. Mantidos na base.</p>)}
    {!ready ? <p role="status">Aguarde as quatro bases válidas e o fim da importação.</p> : eligible.length === 0 ? <p role="status" className="text-error">Nenhuma competência comum entre as três bases temporais.</p> : <>
      <label htmlFor="competence-month">Competência elegível</label>
      <select id="competence-month" value={selected} onChange={(event) => setSelection({ revision, month: event.target.value, confirmed: false })}>
        <option value="">Selecione uma competência</option>
        {eligible.map((month) => <option key={month} value={month}>{monthLabel(month)}</option>)}
      </select>
      {selected && TEMPORAL_ROLES.map((role) => {
        const observed = coverage[role].months.get(selected)
        return observed && partialCoverage(selected, observed) ? <p key={role} className="text-warning small">{SOURCE_LABELS[role]}: intervalo observado não abrange todo o mês. Confira a cobertura; isso não bloqueia a confirmação.</p> : null
      })}
      <button type="button" className="btn btn-primary" disabled={!selected || confirmed} onClick={() => setSelection({ revision, month: selected, confirmed: true })}>{confirmed ? 'Competência confirmada' : 'Confirmar competência'}</button>
      {confirmed && <p role="status">{monthLabel(selected)} confirmada. Pronta para consolidação.</p>}
    </>}
  </section>
    <ConsolidationPanel key={revision + ':' + selected} manager={manager} month={selected} revision={revision}
      confirmed={confirmed === true} busy={snapshot.activeRole !== null} config={config} />
  </>
}
