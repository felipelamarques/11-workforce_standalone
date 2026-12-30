import { describe, expect, it } from 'vitest'
import { commonMonths, partialCoverage, scanCoverage } from '../../src/application/competence/competence.ts'
import { RecordStore } from '../../src/application/import/recordStore.ts'
import { isoToEpochDay } from '../../src/domain/spreadsheet/normalizers.ts'

const day = (date: string) => isoToEpochDay(date)!
function dates(values: string[]) {
  const store = new RecordStore([{ field: 'date', type: 'date', required: true, aliases: ['date'] }])
  for (const value of values) store.append([day(value)])
  return store
}
function overview() {
  const store = new RecordStore(['startDate', 'endDate'].map((field) => ({ field, type: 'date', required: true, aliases: [field] })))
  store.append([day('2026-11-01'), day('2026-11-30')])
  store.append([day('2026-12-01'), day('2026-12-31')])
  store.append([day('2026-11-30'), day('2026-12-01')])
  store.append([day('2026-12-31'), day('2026-12-01')])
  return store
}
describe('competence coverage', () => {
  it('intersects actual months and retains unresolved overview intervals', () => {
    const o = scanCoverage(overview(), 'overview')
    expect(o.unresolvedRows).toBe(2)
    expect(commonMonths({ overview: o, allocation: scanCoverage(dates(['2026-11-01','2027-01-01']), 'allocation'), availability: scanCoverage(dates(['2026-11-15','2026-12-01']), 'availability') })).toEqual(['2026-11'])
  })
  it('reports partial bounds without changing records', () => {
    const store = dates(['2026-11-02','2026-11-30'])
    const result = scanCoverage(store, 'availability')
    expect(partialCoverage('2026-11', result.months.get('2026-11')!)).toBe(true)
    expect(store.length).toBe(2)
    expect(partialCoverage('2026-11', scanCoverage(overview(), 'overview').months.get('2026-11')!)).toBe(false)
  })
  it('does not invent months for missing sources', () => {
    expect(commonMonths({ overview: scanCoverage(overview(), 'overview'), allocation: scanCoverage(undefined, 'allocation'), availability: scanCoverage(dates(['2026-11-01']), 'availability') })).toEqual([])
  })
})
