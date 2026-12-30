import { describe, expect, it } from 'vitest'
import { isoToEpochDay } from './normalizers.ts'
import { validateOverviewDuplicates, type OverviewIdentityRecord } from './overviewValidation.ts'

const day = (text: string): number => isoToEpochDay(text) ?? -1
const record = (employeeId: string, start: string, end: string, row: number): OverviewIdentityRecord => ({
  employeeId,
  startDate: day(start),
  endDate: day(end),
  row,
  sheet: 'Overview',
})

describe('validateOverviewDuplicates', () => {
  it('warns for normalized employee identifiers with the same exact date range', () => {
    const result = validateOverviewDuplicates([
      record('000123', '2024-03-01', '2024-03-31', 2),
      record('123', '2024-03-01', '2024-03-31', 9),
    ])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.issues).toEqual([expect.objectContaining({
        severity: 'warning',
        code: 'DUPLICATE_BUSINESS_KEY',
        row: 9,
        relatedRows: [2, 9],
        identifierMatch: 'normalized-equivalent',
        column: 'employeeId',
      })])
    }
  })

  it('identifies an exact repeated identifier separately from a normalized variation', () => {
    const result = validateOverviewDuplicates([
      record('E1', '2024-03-01', '2024-03-31', 2),
      record('E1', '2024-03-01', '2024-03-31', 9),
    ])
    expect(result.ok && result.issues[0]?.identifierMatch).toBe('exact')
  })

  it('does not treat different date ranges for the same employee as duplicates', () => {
    const result = validateOverviewDuplicates([
      record('E1', '2024-03-01', '2024-03-31', 2),
      record('E1', '2024-03-02', '2024-03-30', 8),
      record('E1', '2024-04-01', '2024-04-30', 9),
      record('E1', '2024-03-01', '2024-04-30', 12),
    ])
    expect(result).toEqual({ ok: true, issues: [] })
  })

  it('warns for exact duplicate ranges even when the range spans calendar months', () => {
    const result = validateOverviewDuplicates([
      record('E1', '2024-03-15', '2024-04-14', 2),
      record('E1', '2024-03-15', '2024-04-14', 9),
    ])
    expect(result.ok && result.issues[0]).toMatchObject({
      severity: 'warning',
      relatedRows: [2, 9],
    })
  })

  it('can validate one explicit competence and rejects malformed competence keys', () => {
    const rows = [
      record('E1', '2024-03-01', '2024-03-31', 2),
      record('E1', '2024-04-01', '2024-04-30', 9),
    ]
    expect(validateOverviewDuplicates(rows, '2024-03')).toEqual({ ok: true, issues: [] })
    expect(validateOverviewDuplicates(rows, '2024-13').ok).toBe(false)
  })
})
