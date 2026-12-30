import { normalizeHeader } from '../../domain/spreadsheet/headers.ts'
import { parseWorkbookContractConfig } from '../../domain/spreadsheet/profileConfig.ts'
import { DEFAULT_SOURCE_CONTRACTS, type SourceContracts } from './sourceContracts.ts'

function entries(value: unknown): [string, unknown][] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error('Expected a nonempty header alias map.')
  }
  return Object.entries(value)
}

// Build-time overlay. Only additional header names are configurable here.
export function localContracts(input: unknown): SourceContracts {
  const contracts = structuredClone(DEFAULT_SOURCE_CONTRACTS)
  const tables = Object.values(contracts).flatMap(contract => contract.tables)
  for (const [id, fields] of entries(input)) {
    const table = tables.find(candidate => candidate.id === id)
    if (!table) throw new Error('Unknown alias table.')
    for (const [field, alias] of entries(fields)) {
      const column = table.columns.find(candidate => candidate.field === field)
      if (!column || typeof alias !== 'string' || !normalizeHeader(alias)) throw new Error('Invalid header alias.')
      const key = normalizeHeader(alias)
      if (table.columns.some(other => other !== column && other.aliases.some(name => normalizeHeader(name) === key))) {
        throw new Error('Ambiguous header alias.')
      }
      if (!column.aliases.some(name => normalizeHeader(name) === key)) {
        Object.assign(column, { aliases: [...column.aliases, alias] })
      }
    }
  }
  for (const contract of Object.values(contracts)) {
    if (!parseWorkbookContractConfig(contract).ok) throw new Error('Invalid local contract.')
  }
  return contracts
}
