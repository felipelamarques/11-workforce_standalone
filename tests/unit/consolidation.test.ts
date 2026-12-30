import { describe, expect, it } from 'vitest'
import { RecordStore, type StoredValue } from '../../src/application/import/recordStore.ts'
import { consolidateMonth, type ConsolidationSources } from '../../src/application/consolidation/consolidate.ts'
import { DEFAULT_CONSOLIDATION_CONFIG, parseConsolidationConfig } from '../../src/application/consolidation/consolidationConfig.ts'
import { MONTH_FIELDS, monthLabels } from '../../src/application/consolidation/monthColumns.ts'
import { isoToEpochDay } from '../../src/domain/spreadsheet/normalizers.ts'
import { OVERVIEW_FULL_PROFILE, AVAILABILITY_CONTRACT_PROFILE, ALLOCATION_CONTRACT_PROFILE, AREA_MAPPING_PROFILE, PROJECT_MAPPING_PROFILE } from '../../src/domain/spreadsheet/profiles.ts'
import type { SourceProfile } from '../../src/domain/spreadsheet/types.ts'

const day = (iso: string) => isoToEpochDay(iso)!
const start = day('2026-11-01'), end = day('2026-11-30'), other = day('2026-12-01')
type Row = Record<string, StoredValue>
const build = (profile: SourceProfile, rows: Row[]) => {
  const store = new RecordStore(profile.columns, true)
  rows.forEach((row, i) => store.append(profile.columns.map(c => row[c.field] ?? null), i + 2))
  return store
}
const person = (employeeId: string | null, extra: Row = {}): Row => ({
  employeeId, startDate: start, endDate: end, profitCenter: '123 - Example', scheduledHours: 10,
  scheduledInternalHours: 5, professionalCategory: 'Non-staff', scheduledRatio: .5, ...extra,
})
const inputs = (people: Row[] = [person('001'), person('002', { profitCenter: '999' })]): ConsolidationSources => ({
  overview: build(OVERVIEW_FULL_PROFILE, people),
  availability: build(AVAILABILITY_CONTRACT_PROFILE, [
    { employeeId: '1', date: start, availableHours: 12 },
    { employeeId: '0001', date: end, availableHours: -2 },
    { employeeId: '1', date: other, availableHours: 999 },
    { employeeId: '3', date: start, availableHours: null },
    { employeeId: '100', date: start, availableHours: 5 },
  ]),
  allocation: build(ALLOCATION_CONTRACT_PROFILE, [
    { employeeId: '01', date: start, projectName: ' EXAMPLE  Project ', scheduledHours: 3 },
    { employeeId: '1', date: end, projectName: 'example project', scheduledHours: 2 },
    { employeeId: '1', date: start, projectName: 'external', scheduledHours: 42 },
    { employeeId: '1', date: other, projectName: 'example project', scheduledHours: 999 },
    { employeeId: '3', date: start, projectName: 'second', scheduledHours: null },
    { employeeId: '100', date: start, projectName: 'second', scheduledHours: 1 },
  ]),
  areas: build(AREA_MAPPING_PROFILE, [{ profitCenterDescription: '123 - Example', area: 'North' }]),
  projects: build(PROJECT_MAPPING_PROFILE, [
    { projectName: 'example project', internalCategory: 'IC 1' },
    { projectName: 'EXAMPLE PROJECT', internalCategory: 'IC 1' },
    { projectName: 'second', internalCategory: 'IC 2' },
  ]),
})
const run = (sources = inputs()) => consolidateMonth(sources, '2026-11', DEFAULT_CONSOLIDATION_CONFIG)
const values = (result: Awaited<ReturnType<typeof run>>, row: number) =>
  Object.fromEntries(MONTH_FIELDS.map(f => [f, result.store.valueAt(result.store.columnIndex(f), row)]))

describe('monthly consolidation', () => {
  it('joins by normalized identifier, preserves source fields and sums only mapped projects in the selected month', async () => {
    const result = await run()
    expect(MONTH_FIELDS).toHaveLength(36)
    expect(monthLabels(DEFAULT_CONSOLIDATION_CONFIG)).toHaveLength(36)
    expect(result.store.length).toBe(2)
    expect(values(result, 0)).toMatchObject({ employeeId: '001', area: 'North', availableHours: 10,
      capacity: 25, internal1: 5, internal2: 0, internal7: 0, professionalCategory: 'Non-staff', scheduledRatio: .5 })
    expect(values(result, 1)).toMatchObject({ employeeId: '002', area: 'SemArea-DePara', availableHours: 0,
      capacity: 15, internal1: 0 })
    expect(result.diagnostics).toMatchObject({ unmappedAreaRows: 1, noAvailabilityRows: 1, noInternalCodeRows: 1,
      allocationMatched: 3, availabilityWithoutOverview: 2, allocationWithoutOverview: 2 })
    expect((await run()).outputChecksum).toBe(result.outputChecksum)
  })
  it('preserves null for records with no valid hours and reports missing identifiers', async () => {
    const result = await run(inputs([person('3'), person(null)]))
    expect(values(result, 0)).toMatchObject({ availableHours: null, internal1: 0, internal2: null, capacity: 15 })
    expect(values(result, 1)).toMatchObject({ employeeId: null, availableHours: null, internal1: null })
    expect(result.diagnostics.overviewMissingId).toBe(1)
    expect(result.diagnostics.allocationMissingKeyOrHours).toBe(1)
    expect(result.diagnostics.availabilityMissingKeyOrHours).toBe(1)
  })
  it('retains duplicate rows and warns about repeated monthly complements, without allocating other months or ambiguous dates', async () => {
    const sources = inputs([person('1'), person('001'), person('2', { startDate: other, endDate: other }),
      person('3', { endDate: other }), person('4', { endDate: null })])
    const result = await run(sources)
    expect(sources.overview.length).toBe(5)
    expect(result.store.length).toBe(2)
    expect(result.store.sourceRowAt(1)).toBe(3)
    expect(result.diagnostics).toMatchObject({ repeatedEmployeeMonthRows: 1, overlappingEmployeeDateRanges: 1, overviewOutsideMonth: 1, overviewUnresolved: 2 })
    expect(values(result, 1)).toMatchObject({ employeeId: '001', internal1: 5 })
  })
  it('discards exact source-row duplicates, while keeping distinct rows for one employee scoped to their own date intervals', async () => {
    const base = inputs([
      person('77', { startDate: start, endDate: day('2026-11-15'), scheduledHours: 1, scheduledInternalHours: 8 }),
      person('77', { startDate: day('2026-11-16'), endDate: end, scheduledHours: 2, scheduledInternalHours: 10 }),
      person('77', { startDate: start, endDate: day('2026-11-15'), scheduledHours: 1, scheduledInternalHours: 8 }),
    ])
    const sources: ConsolidationSources = { ...base, availability: build(AVAILABILITY_CONTRACT_PROFILE, [
      { employeeId: '77', date: day('2026-11-05'), availableHours: 4 },
      { employeeId: '77', date: day('2026-11-05'), availableHours: 4 },
      { employeeId: '77', date: day('2026-11-20'), availableHours: 6 },
    ]), allocation: build(ALLOCATION_CONTRACT_PROFILE, [
      { employeeId: '77', date: day('2026-11-05'), projectName: 'example project', scheduledHours: 3 },
      { employeeId: '77', date: day('2026-11-05'), projectName: 'example project', scheduledHours: 3 },
      { employeeId: '77', date: day('2026-11-20'), projectName: 'example project', scheduledHours: 5 },
    ]) }
    const result = await run(sources)
    expect(result.store.length).toBe(2)
    expect(values(result, 0)).toMatchObject({ employeeId: '77', availableHours: 4, internal1: 3, internal7: 5, capacity: 13 })
    expect(values(result, 1)).toMatchObject({ employeeId: '77', availableHours: 6, internal1: 5, internal7: 5, capacity: 18 })
    expect(result.diagnostics).toMatchObject({
      exactDuplicateOverviewRows: 1, exactDuplicateAvailabilityRows: 1, exactDuplicateAllocationRows: 1,
      repeatedEmployeeMonthRows: 1, overlappingEmployeeDateRanges: 0,
    })
  })
  it('routes unclassified allocation hours to residual Other ICs and warns when the residual is negative', async () => {
    const base = inputs([person('77', { scheduledInternalHours: 12 })])
    const sources: ConsolidationSources = { ...base,
      projects: build(PROJECT_MAPPING_PROFILE, [{ projectName: 'unclassified', internalCategory: 'Future category' }]),
      allocation: build(ALLOCATION_CONTRACT_PROFILE, [
      { employeeId: '77', date: start, projectName: 'unclassified', scheduledHours: 5 },
      ]),
      availability: build(AVAILABILITY_CONTRACT_PROFILE, [{ employeeId: '77', date: start, availableHours: 1 }]),
    }
    const positive = await run(sources)
    expect(values(positive, 0)).toMatchObject({ internal1: 0, internal7: 12 })

    const negative = await run({ ...sources,
      overview: build(OVERVIEW_FULL_PROFILE, [person('77', { scheduledInternalHours: 4 })]),
      projects: build(PROJECT_MAPPING_PROFILE, [{ projectName: 'mapped', internalCategory: 'IC 1' }]),
      allocation: build(ALLOCATION_CONTRACT_PROFILE, [{ employeeId: '77', date: start, projectName: 'mapped', scheduledHours: 7 }]),
    })
    expect(values(negative, 0)).toMatchObject({ internal1: 7, internal7: -3 })
    expect(negative.diagnostics.negativeOtherInternalRows).toBe(1)
  })
  it('reports only conflicting area or project targets as a broken De-Para', async () => {
    await expect(run({ ...inputs(), areas: build(AREA_MAPPING_PROFILE, [
      { profitCenterDescription: '123', area: 'North' }, { profitCenterDescription: '123 - X', area: 'South' },
    ]) })).rejects.toThrow(/De\/Para quebrado: Profit Center 123/)
    await expect(run({ ...inputs(), projects: build(PROJECT_MAPPING_PROFILE, [
      { projectName: 'x', internalCategory: 'IC 1' }, { projectName: 'X', internalCategory: 'IC 2' },
    ]) })).rejects.toThrow(/De\/Para quebrado: projeto "X" aponta para mais de uma categoria IC/)
    await expect(run({ ...inputs(), areas: build(AREA_MAPPING_PROFILE, [
      { profitCenterDescription: '123', area: 'North' }, { profitCenterDescription: '123 - X', area: 'North' },
    ]) })).resolves.toMatchObject({ store: { length: 2 } })
  })
  it('validates category configuration, including aliases across slots', () => {
    expect(() => parseConsolidationConfig({ internalCategories: [] })).toThrow()
    const categories = DEFAULT_CONSOLIDATION_CONFIG.internalCategories.map(x => ({ ...x }))
    categories[1] = { label: 'IC 2', aliases: ['  ic 1 '] }
    expect(() => parseConsolidationConfig({ internalCategories: categories })).toThrow(/Conflicting/)
  })
  it('requires a common month and handles cooperative cancellation', async () => {
    await expect(consolidateMonth(inputs(), '2026-12', DEFAULT_CONSOLIDATION_CONFIG)).rejects.toThrow(/competência comum/)
    const controller = new AbortController()
    const pending = consolidateMonth(inputs(), '2026-11', DEFAULT_CONSOLIDATION_CONFIG, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
