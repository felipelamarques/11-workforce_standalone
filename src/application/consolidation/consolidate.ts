import { extractProfitCenterCode, normalizeProjectName } from '../../domain/spreadsheet/identifiers.ts'
import { isoToEpochDay } from '../../domain/spreadsheet/normalizers.ts'
import { RecordStore, type ReadonlyRecordStore, type StoredValue } from '../import/recordStore.ts'
import { storeChecksum } from '../import/storeChecksum.ts'
import { categoryIndex, categoryKey, CATEGORY_NORMALIZATION, type ConsolidationConfig, type InternalField, IC_FIELDS } from './consolidationConfig.ts'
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
  overlappingEmployeeDateRanges: number
  exactDuplicateOverviewRows: number
  exactDuplicateAllocationRows: number
  exactDuplicateAvailabilityRows: number
  unmappedAreaRows: number
  noAvailabilityRows: number
  noInternalCodeRows: number
  negativeOtherInternalRows: number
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
type DailyHours = Map<number, Hours>
type DailyInternalHours = Map<number, Map<InternalField, Hours>>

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
function exactRowKey(store: ReadonlyRecordStore, row: number, columns: readonly number[]): string {
  return JSON.stringify(columns.map(column => store.valueAt(column, row)))
}
function addDaily(map: Map<string, DailyHours>, id: string, day: number, hours: StoredValue): void {
  const dates = map.get(id) ?? new Map<number, Hours>()
  dates.set(day, accumulate(dates.get(day), hours))
  map.set(id, dates)
}
function addDailyInternal(map: Map<string, DailyInternalHours>, id: string, day: number,
  category: InternalField, hours: StoredValue): void {
  const dates = map.get(id) ?? new Map<number, Map<InternalField, Hours>>()
  const categories = dates.get(day) ?? new Map<InternalField, Hours>()
  categories.set(category, accumulate(categories.get(category), hours))
  dates.set(day, categories)
  map.set(id, dates)
}
function rangeHours(dates: DailyHours | undefined, first: number, after: number): Hours | undefined {
  if (!dates) return undefined
  let found = false
  const result: Hours = { sum: 0, known: 0 }
  for (let day = first; day < after; day++) {
    const entry = dates.get(day)
    if (!entry) continue
    found = true
    result.sum += entry.sum
    result.known += entry.known
  }
  return found ? result : undefined
}
function rangeCategoryHours(dates: DailyInternalHours | undefined, category: InternalField,
  first: number, after: number): Hours | undefined {
  if (!dates) return undefined
  let found = false
  const result: Hours = { sum: 0, known: 0 }
  for (let day = first; day < after; day++) {
    const entry = dates.get(day)?.get(category)
    if (!entry) continue
    found = true
    result.sum += entry.sum
    result.known += entry.known
  }
  return found ? result : undefined
}

function makeMappings(sources: ConsolidationSources, config: ConsolidationConfig) {
  const areas = new Map<string, string>()
  const projects = new Map<string, InternalField | null>()
  const categories = categoryIndex(config)
  const { areas: areaStore, projects: projectStore } = sources
  requireColumns(areaStore, ['profitCenterDescription', 'area'])
  requireColumns(projectStore, ['projectName', 'internalCategory'])
  const areaCode = areaStore.columnIndex('profitCenterDescription')
  const areaTarget = areaStore.columnIndex('area')
  const areaRows = new Map<string, number>()
  for (let row = 0; row < areaStore.length; row++) {
    const code = extractProfitCenterCode(text(areaStore.valueAt(areaCode, row)))
    const area = text(areaStore.valueAt(areaTarget, row))
    if (!code || !area) {
      throw new Error('Mapeamento de Área inválido: Profit Center ou Área vazios/inválidos na linha ' + sourceRow(areaStore, row) + '.')
    }
    const previous = areas.get(code)
    if (previous !== undefined && previous !== area) {
      throw new Error('De/Para quebrado: Profit Center ' + code + ' aponta para as Áreas "' + previous +
        '" e "' + area + '" (linhas ' + areaRows.get(code) + ' e ' + sourceRow(areaStore, row) + ').')
    }
    areas.set(code, area)
    areaRows.set(code, sourceRow(areaStore, row))
  }
  const projectColumn = projectStore.columnIndex('projectName')
  const categoryColumn = projectStore.columnIndex('internalCategory')
  const projectRows = new Map<string, number>()
  const projectTargets = new Map<string, string>()
  for (let row = 0; row < projectStore.length; row++) {
    const name = normalizeProjectName(text(projectStore.valueAt(projectColumn, row)), CATEGORY_NORMALIZATION)
    const rawCategory = text(projectStore.valueAt(categoryColumn, row))
    const category = categories.get(categoryKey(rawCategory))
    if (!name || !rawCategory) {
      throw new Error('Mapeamento de IC inválido: projeto ou categoria vazios na linha ' + sourceRow(projectStore, row) + '.')
    }
    const target = category ?? `unconfigured:${categoryKey(rawCategory)}`
    const previousTarget = projectTargets.get(name)
    if (previousTarget !== undefined && target !== previousTarget) {
      throw new Error('De/Para quebrado: projeto "' + text(projectStore.valueAt(projectColumn, row)) +
        '" aponta para mais de uma categoria IC (linhas ' + projectRows.get(name) + ' e ' + sourceRow(projectStore, row) + ').')
    }
    projects.set(name, category ?? null)
    projectTargets.set(name, target)
    if (!projectRows.has(name)) projectRows.set(name, sourceRow(projectStore, row))
  }
  if (!areas.size || !projects.size) throw new Error('De/Para incompleto: tabelas de Área e IC precisam ter dados.')
  return { areas, projects }
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Consolidação cancelada.', 'AbortError')
}

// Consolidation is scoped by employee and by the Overview row's exact date interval.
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
    overlappingEmployeeDateRanges: 0,
    exactDuplicateOverviewRows: 0, exactDuplicateAllocationRows: 0, exactDuplicateAvailabilityRows: 0,
    unmappedAreaRows: 0, noAvailabilityRows: 0, noInternalCodeRows: 0, negativeOtherInternalRows: 0,
    allocationInMonth: 0, allocationMatched: 0, allocationMissingDate: 0, allocationMissingKeyOrHours: 0,
    availabilityInMonth: 0, availabilityMissingDate: 0, availabilityMissingKeyOrHours: 0,
    availabilityWithoutOverview: 0, allocationWithoutOverview: 0,
  }
  const checkpoint = async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); throwIfCancelled(signal) }
  const available = new Map<string, DailyHours>()
  const availDate = availability.columnIndex('date'), availHours = availability.columnIndex('availableHours')
  const availId = availability.columnIndex('employeeId')
  const availSeen = new Set<string>()
  for (let row = 0; row < availability.length; row++) {
    if ((row & 16383) === 0) await checkpoint()
    const identity = exactRowKey(availability, row, [availDate, availId, availHours])
    if (availSeen.has(identity)) { diagnostics.exactDuplicateAvailabilityRows++; continue }
    availSeen.add(identity)
    const day = availability.valueAt(availDate, row)
    if (day === null) diagnostics.availabilityMissingDate++
    if (!inMonth(day)) continue
    diagnostics.availabilityInMonth++
    const id = keyAt(availability, row), hours = availability.valueAt(availHours, row)
    if (!id || hours === null) diagnostics.availabilityMissingKeyOrHours++
    if (id) addDaily(available, id, day, hours)
  }
  const internal = new Map<string, DailyInternalHours>()
  const allocateDate = allocation.columnIndex('date'), allocateHours = allocation.columnIndex('scheduledHours')
  const allocateId = allocation.columnIndex('employeeId'), projectName = allocation.columnIndex('projectName')
  const allocationSeen = new Set<string>()
  for (let row = 0; row < allocation.length; row++) {
    if ((row & 16383) === 0) await checkpoint()
    const identity = exactRowKey(allocation, row, [allocateDate, allocateId, projectName, allocateHours])
    if (allocationSeen.has(identity)) { diagnostics.exactDuplicateAllocationRows++; continue }
    allocationSeen.add(identity)
    const day = allocation.valueAt(allocateDate, row)
    if (day === null) diagnostics.allocationMissingDate++
    if (!inMonth(day)) continue
    diagnostics.allocationInMonth++
    const id = keyAt(allocation, row), hours = allocation.valueAt(allocateHours, row)
    const name = text(allocation.valueAt(projectName, row))
    if (!id || hours === null || !name) diagnostics.allocationMissingKeyOrHours++
    const category = projects.get(normalizeProjectName(name, CATEGORY_NORMALIZATION))
    if (!category || !id) continue
    addDailyInternal(internal, id, day, category, hours)
    if (hours !== null) diagnostics.allocationMatched++
  }
  const startDate = overview.columnIndex('startDate'), endDate = overview.columnIndex('endDate')
  const directColumns = MONTH_FIELDS.map(field => overview.columnIndex(field))
  const store = new RecordStore(MONTH_COLUMNS, true)
  const seenEmployee = new Map<string, number>()
  const rangesByEmployee = new Map<string, Array<{ first: number; end: number }>>()
  const overviewSeen = new Set<string>()
  for (let row = 0; row < overview.length; row++) {
    if ((row & 4095) === 0) await checkpoint()
    const start = overview.valueAt(startDate, row), end = overview.valueAt(endDate, row)
    const identity = JSON.stringify([start, end, ...directColumns.map(column => overview.valueAt(column, row))])
    if (overviewSeen.has(identity)) { diagnostics.exactDuplicateOverviewRows++; continue }
    overviewSeen.add(identity)
    if (typeof start !== 'number' || typeof end !== 'number' || start > end ||
      new Date(start * 86_400_000).toISOString().slice(0, 7) !== new Date(end * 86_400_000).toISOString().slice(0, 7)) {
      diagnostics.overviewUnresolved++
      continue
    }
    if (!inMonth(start) || !inMonth(end)) { diagnostics.overviewOutsideMonth++; continue }
    const id = keyAt(overview, row)
    if (!id) diagnostics.overviewMissingId++
    else {
      const count = seenEmployee.get(id) ?? 0
      if (count) diagnostics.repeatedEmployeeMonthRows++
      seenEmployee.set(id, count + 1)
      const ranges = rangesByEmployee.get(id) ?? []
      for (const range of ranges) if (start <= range.end && end >= range.first) diagnostics.overlappingEmployeeDateRanges++
      ranges.push({ first: start, end })
      rangesByEmployee.set(id, ranges)
    }
    const code = extractProfitCenterCode(text(overview.valueAt(overview.columnIndex('profitCenter'), row)))
    const area = code ? areas.get(code) : undefined
    if (!area) diagnostics.unmappedAreaRows++
    const availabilityRange = id ? rangeHours(available.get(id), start, end + 1) : undefined
    if (id && !availabilityRange) diagnostics.noAvailabilityRows++
    const avail = id ? hoursValue(availabilityRange) : null
    const internalByCategory = IC_FIELDS.slice(0, 6).map(field =>
      id ? rangeCategoryHours(internal.get(id), field, start, end + 1) : undefined)
    const scheduled = overview.valueAt(overview.columnIndex('scheduledHours'), row)
    const scheduledIC = overview.valueAt(overview.columnIndex('scheduledInternalHours'), row)
    const knownCategoryHours = internalByCategory.map(hoursValue)
    const otherInternal = typeof scheduledIC === 'number' && knownCategoryHours.every(value => typeof value === 'number')
      ? scheduledIC - knownCategoryHours.reduce<number>((sum, value) => sum + (value as number), 0)
      : null
    if (typeof otherInternal === 'number' && otherInternal < 0) diagnostics.negativeOtherInternalRows++
    const hasInternalRecord = internalByCategory.some(Boolean)
    if (id && !hasInternalRecord) diagnostics.noInternalCodeRows++
    const capacity = [avail, scheduled, scheduledIC].reduce<number>((sum, value) => sum + (typeof value === 'number' ? value : 0), 0)
    if (!Number.isFinite(capacity)) throw new Error('Capacidade fora dos limites numéricos.')
    const record = MONTH_FIELDS.map((field, index): StoredValue => {
      if (field === 'area') return area ?? 'SemArea-DePara'
      if (field === 'capacity') return capacity
      if (field === 'availableHours') return avail
      if (field === 'internal7') return id ? otherInternal : null
      if (field.startsWith('internal')) {
        const categoryIndex = IC_FIELDS.indexOf(field as InternalField)
        return id ? hoursValue(internalByCategory[categoryIndex]!) : null
      }
      return overview.valueAt(directColumns[index]!, row)
    })
    store.append(record, sourceRow(overview, row))
  }
  if (!store.length || !diagnostics.allocationInMonth || !diagnostics.availabilityInMonth) {
    throw new Error('Não há competência comum entre as três bases temporais.')
  }
  for (const id of available.keys()) if (!seenEmployee.has(id)) diagnostics.availabilityWithoutOverview++
  for (const id of internal.keys()) if (!seenEmployee.has(id)) diagnostics.allocationWithoutOverview++
  throwIfCancelled(signal)
  return { month, store, diagnostics, outputChecksum: storeChecksum(store, MONTH_FIELDS), elapsedMs: performance.now() - started }
}
