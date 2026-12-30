import type { ImportManager } from '../sources/ImportManager.ts'
import { competenceRevision } from '../competence/competence.ts'
import { consolidateMonth, throwIfCancelled, type ConsolidationResult } from './consolidate.ts'
import type { ConsolidationConfig } from './consolidationConfig.ts'

export async function consolidateSession(manager: ImportManager, month: string, revision: string,
  config: ConsolidationConfig, signal?: AbortSignal): Promise<ConsolidationResult> {
  const assertCurrent = () => {
    throwIfCancelled(signal)
    const snapshot = manager.getSnapshot()
    if (snapshot.readyCount !== 4 || snapshot.activeRole !== null || competenceRevision(snapshot) !== revision) {
      throw new Error('As bases foram alteradas. Confirme a competência novamente.')
    }
    if (snapshot.sources.mapping.committed?.summary.tables.some(table => table.recordsRejected > 0)) {
      throw new Error('O De-Para possui registros rejeitados. Corrija o arquivo de mapeamento.')
    }
  }
  assertCurrent()
  const overview = manager.getStore('overview', 'overview'), allocation = manager.getStore('allocation', 'allocation')
  const availability = manager.getStore('availability', 'availability')
  const areas = manager.getStore('mapping', 'area-mapping'), projects = manager.getStore('mapping', 'project-mapping')
  if (!overview || !allocation || !availability || !areas || !projects) throw new Error('As quatro fontes devem estar disponíveis.')
  const result = await consolidateMonth({ overview, allocation, availability, areas, projects }, month, config, signal)
  assertCurrent()
  return result
}
