import { describe, expect, it } from 'vitest'
import { AVAILABILITY_PROFILE } from '../../domain/spreadsheet/profiles.ts'
import { RecordStore } from './recordStore.ts'

describe('RecordStore', () => {
  it('stores values across chunk boundaries and interns strings', () => {
    const store = new RecordStore(AVAILABILITY_PROFILE.columns)
    const total = 70_000
    for (let i = 0; i < total; i++) store.append([i, `E${i % 3}`, i % 2 === 0 ? 1.5 : null])
    expect(store.length).toBe(total)
    expect(store.valueAt(0, 65_536)).toBe(65_536)
    expect(store.valueAt(1, 69_999)).toBe(`E${69_999 % 3}`)
    expect(store.valueAt(2, 1)).toBeNull()
    expect(store.valueAt(2, 2)).toBe(1.5)
    expect(store.valueAt(0, total)).toBeNull()
  })

  it('iterates date values', () => {
    const store = new RecordStore(AVAILABILITY_PROFILE.columns)
    store.append([10, 'a', 1])
    store.append([null, 'b', 1])
    const seen: number[] = []
    store.forEachDate('date', (day) => seen.push(day))
    expect(seen).toEqual([10])
  })

  it('retains source row numbers only when requested', () => {
    const store = new RecordStore(AVAILABILITY_PROFILE.columns, true)
    store.append([10, 'A1', 8], 42)
    expect(store.sourceRowAt(0)).toBe(42)
    expect(new RecordStore(AVAILABILITY_PROFILE.columns).sourceRowAt(0)).toBeNull()
  })

  it('exposes normalized identifier keys without replacing the original value', () => {
    const store = new RecordStore(AVAILABILITY_PROFILE.columns)
    store.append([10, '000123', 8])
    const employeeColumn = store.columnIndex('employeeId')
    expect(store.valueAt(employeeColumn, 0)).toBe('000123')
    expect(store.comparisonKeyAt('employeeId', 0)).toBe('123')
    expect(store.comparisonKeyAt('availableHours', 0)).toBeNull()
  })

  it('supports smaller chunks for multi-table workbooks without changing the legacy default', () => {
    const compact = new RecordStore(AVAILABILITY_PROFILE.columns, true, 8)
    for (let index = 0; index < 257; index++) compact.append([index, `E${index}`, index], index + 1)
    expect(compact.valueAt(0, 255)).toBe(255)
    expect(compact.valueAt(0, 256)).toBe(256)
    expect(compact.sourceRowAt(256)).toBe(257)
  })
})
