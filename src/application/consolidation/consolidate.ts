import { extractProfitCenterCode, normalizeProjectName } from '../../domain/spreadsheet/identifiers.ts'
import { isoToEpochDay } from '../../domain/spreadsheet/normalizers.ts'
import { RecordStore, type ReadonlyRecordStore, type StoredValue } from '../import/recordStore.ts'
import { storeChecksum } from '../import/storeChecksum.ts'
import { categoryIndex, categoryKey, CATEGORY_NORMALIZATION, type ConsolidationConfig, type InternalField } from './consolidationConfig.ts'
import { MONTH_COLUMNS, MONTH_FIELDS } from './monthColumns.ts'

export interface ConsolidationSources {
  readonly overview: ReadonlyRecordStore
  readonly allocation: ReadonlyRecordStore
  readonly availability: ReadonlyRecordStore
  readonly areas: ReadonlyRecordStore
  readonly projects: ReadonlyRecordStore
}
export interface ConsolidationDiagnostics {
  overviewOutsideMonth: number
  overviewUnresolved: number
  overviewMissingId: number
  repeatedEmployeeMonthRows: number
  unmappedAreaRows: number
  noAvailabilityRows: number
  noInternalCodeRows: number
  allocationInMonth: number
  allocationMatched: number
  allocationMissingDate: number
  allocationMissingKeyOrHours: number
  availabilityInMonth: number
  availabilityMissingDate: number
  availabilityMissingKeyOrHours: number
  availabilityWithoutOverview: number
  allocationWithoutOverview: number
}
export interface ConsolidationResult {
  readonly month: string
  readonly store: ReadonlyRecordStore
  readonly outputChecksum: string
  readonly diagnostics: Readonly<ConsolidationDiagnostics>
  readonly elapsedMs: number
}

type Hours = { sum: number; known: number }
function accumulate(previous: Hours | undefined, hours: StoredValue): Hours {
  const entry = previous ?? { sum: 0, known: 0 }
  if (typeof hours === 'number') { entry.sum += hours; entry.known++ }
  if (!Number.isFinite(entry.sum)) throw new Error('Soma de horas fora dos limites numéricos.')
  return entry
}
function hoursValue(entry: Hours | undefined): number | null {
  return entry ? entry.known ? entry.sum : null : 0
}
function keyAt(store: ReadonlyRecordStore, row: number): string | null {
  return store.comparisonKeyAt('employeeId', row) || null
}
function text(value: StoredValue): string {
  return typeof value === 'string' ? value.trim() : ''
}
function requireColumns(store: ReadonlyRecordStore, fields: readonly string[]): void {
  if (fields.some(field => store.columnIndex(field) < 0)) throw new Error('Base consolidável incompleta.')
}
function sourceRow(store: ReadonlyRecordStore, row: number): number {
  return store.sourceRowAt(row) ?? row + 2
}

function makeMappings(sources: ConsolidationSources, config: ConsolidationConfig) {
  const areas = new Map<string, string>()
  const projects = new Map<string, InternalField>()
  const categories = categoryIndex(config)
  const { areas: areaStore, projects: projectStore } = sources
  requireColumns(areaStore, ['profitCenterDescription', 'area'])
  requireColumns(projectStore, ['projectName', 'internalCategory'])
  for (let row = 0; row < areaStore.length; row++) {
    const code = extractProfitCenterCode(text(areaStore.valueAt(areaStore.columnIndex('profitCenterDescription'), row)))
    const area = text(areaStore.valueAt(areaStore.columnIndex('area'), row))
    if (!code || !area || (areas.has(code) && areas.get(code) !== area)) {
      throw new Error('De-Para de áreas inválido ou conflitante. Linha ' + sourceRow(areaStore, row) + '.')
    }
    areas.set(code, area)
  }
  for (let row = 0; row < projectStore.length; row++) {
    const name = normalizeProjectName(text(projectStore.valueAt(projectStore.columnIndex('projectName'), row)), CATEGORY_NORMALIZATION)
    const category = categories.get(categoryKey(text(projectStore.valueAt(projectStore.columnIndex('internalCategory'), row))))
    if (!name || !category || (projects.has(name) && projects.get(name) !== category)) {
      throw new Error('De-Para de projetos contém categoria desconhecida ou conflito. Linha ' + sourceRow(projectStore, row) + '.')
    }
    projects.set(name, category)
  }
  if (!areas.size || !projects.size) throw new Error('De-Para incompleto.')
  return { areas, projects }
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Consolidação cancelada.', 'AbortError')
}

// Monthly inputs are already normalized. Yield periodically so the UI can
// process cancellation and source replacement, without copying input buffers.
export async function consolidateMonth(sources: ConsolidationSources, month: string, config: ConsolidationConfig,
  signal?: AbortSignal): Promise<ConsolidationResult> {
  const started = performance.now()
  throwIfCancelled(signal)
  const first = isoToEpochDay(month + '-01')
  if (first === null || !/^\d{4}-\d{2}$/.test(month)) throw new Error('Competência inválida.')
  const next = new Date(first * 86_400_000)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const after = next.getTime() / 86_400_000
  const inMonth = (day: StoredValue): day is number => typeof day === 'number' && day >= first && day < after
  const { overview, allocation, availability } = sources
  requireColumns(overview, ['startDate', 'endDate'])
  requireColumns(overview, MONTH_FIELDS.filter(field => !['area', 'capacity', 'availableHours'].includes(field) && !field.startsWith('internal')))
  requireColumns(allocation, ['date', 'employeeId', 'scheduledHours', 'projectName'])
  requireColumns(availability, ['date', 'employeeId', 'availableHours'])
  const { areas, projects } = makeMappings(sources, config)
  const diagnostics: ConsolidationDiagnostics = {
    overviewOutsideMonth: 0, overviewUnresolved: 0, overviewMissingId: 0, repeatedEmployeeMonthRows: 0,
    unmappedAreaRows: 0, noAvailabilityRows: 0, noInternalCodeRows: 0, allocationInMonth: 0, allocationMatched: 0,
    allocationMissingDate: 0, allocationMissingKeyOrHours: 0, availabilityInMonth: 0,
    availabilityMissingDate: 0, availabilityMissingKeyOrHours: 0, availabilityWithoutOverview: 0, allocationWithoutOverview: 0,
  }
  const checkpoint = async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); throwIfCancelled(signal) }
  const available = new Map<string, Hours>()
  const availDate = availability.columnIndex('date'), availHours = availability.columnIndex('availableHours')
  for (let row = 0; row < availability.length; row++) {
    if ((row & 16383) === 0) await checkpoint()
    const day = availability.valueAt(availDate, row)
    if (day === null) diagnostics.availabilityMissingDate++
    if (!inMonth(day)) continue
    diagnostics.availabilityInMonth++
    const id = keyAt(availability, row), hours = availability.valueAt(availHours, row)
    if (!id || hours === null) diagnostics.availabilityMissingKeyOrHours++
    if (id) available.set(id, accumulate(available.get(id), hours))
  }
  const internal = new Map<string, Map<InternalField, Hours>>()
  const allocateDate = allocation.columnIndex('date'), allocateHours = allocation.columnIndex('scheduledHours')
  const projectName = allocation.columnIndex('projectName')
  for (let row = 0; row < allocation.length; row++) {
    if ((row & 16383) === 0) await checkpoint()
    const day = allocation.valueAt(allocateDate, row)
    if (day === null) diagnostics.allocationMissingDate++
    if (!inMonth(day)) continue
    diagnostics.allocationInMonth++
    const id = keyAt(allocation, row), hours = allocation.valueAt(allocateHours, row)
    const name = text(allocation.valueAt(projectName, row))
    if (!id || hours === null || !name) diagnostics.allocationMissingKeyOrHours++
    const category = projects.get(normalizeProjectName(name, CATEGORY_NORMALIZATION))
    if (!category || !id) continue
    const sums = internal.get(id) ?? new Map<InternalField, Hours>()
    sums.set(category, accumulate(sums.get(category), hours))
    internal.set(id, sums)
    if (hours !== null) diagnostics.allocationMatched++
  }
  const startDate = overview.columnIndex('startDate'), endDate = overview.columnIndex('endDate')
  const directColumns = MONTH_FIELDS.map(field => overview.columnIndex(field))
  const store = new RecordStore(MONTH_COLUMNS, true)
  const seen = new Map<string, number>()
  for (let row = 0; row < overview.length; row++) {
    if ((row & 4095) === 0) await checkpoint()
    const start = overview.valueAt(startDate, row), end = overview.valueAt(endDate, row)
    if (typeof start !== 'number' || typeof end !== 'number' || start > end ||
      new Date(start * 86_400_000).toISOString().slice(0, 7) !== new Date(end * 86_400_000).toISOString().slice(0, 7)) {
      diagnostics.overviewUnresolved++
      continue
    }
    if (!inMonth(start) || !inMonth(end)) { diagnostics.overviewOutsideMonth++; continue }
    const id = keyAt(overview, row)
    if (!id) diagnostics.overviewMissingId++
    else {
      const count = seen.get(id) ?? 0
      if (count) diagnostics.repeatedEmployeeMonthRows += count === 1 ? 2 : 1
      seen.set(id, count + 1)
    }
    const code = extractProfitCenterCode(text(overview.valueAt(overview.columnIndex('profitCenter'), row)))
    const area = code ? areas.get(code) : undefined
    if (!area) diagnostics.unmappedAreaRows++
    if (id && !available.has(id)) diagnostics.noAvailabilityRows++
    if (id && !internal.has(id)) diagnostics.noInternalCodeRows++
    const avail = id ? hoursValue(available.get(id)) : null
    const scheduled = overview.valueAt(overview.columnIndex('scheduledHours'), row)
    const scheduledIC = overview.valueAt(overview.columnIndex('scheduledInternalHours'), row)
    const capacity = [avail, scheduled, scheduledIC].reduce<number>((sum, value) => sum + (typeof value === 'number' ? value : 0), 0)
    if (!Number.isFinite(capacity)) throw new Error('Capacidade fora dos limites numéricos.')
    const record = MONTH_FIELDS.map((field, index): StoredValue => {
      if (field === 'area') return area ?? 'SemArea-DePara'
      if (field === 'capacity') return capacity
      if (field === 'availableHours') return avail
      if (field.startsWith('internal')) return id ? hoursValue(internal.get(id)?.get(field as InternalField)) : null
      return overview.valueAt(directColumns[index]!, row)
    })
    store.append(record, sourceRow(overview, row))
  }
  if (!store.length || !diagnostics.allocationInMonth || !diagnostics.availabilityInMonth) {
    throw new Error('Não há competência comum entre as três bases temporais.')
  }
  for (const id of available.keys()) if (!seen.has(id)) diagnostics.availabilityWithoutOverview++
  for (const id of internal.keys()) if (!seen.has(id)) diagnostics.allocationWithoutOverview++
  throwIfCancelled(signal)
  return { month, store, diagnostics, outputChecksum: storeChecksum(store, MONTH_FIELDS), elapsedMs: performance.now() - started }
}
