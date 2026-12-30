import { describe, expect, it } from 'vitest'
import { detectSchema } from './schemaDetection.ts'
import { AVAILABILITY_PROFILE } from './profiles.ts'

const header = ['Employee ID', 'Notes', 'DATE', 'Available_Hours']

describe('detectSchema', () => {
  it('finds reordered headers with accents, case and extra columns', () => {
    const result = detectSchema(
      [{ sheetName: 'Data', rows: [['title'], [], header.map((h) => h), [1, 2, 3, 4]] }],
      AVAILABILITY_PROFILE,
      25,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.schema.headerRowIndex).toBe(2)
      expect(result.schema.columnIndexByField.get('date')).toBe(2)
      expect(result.schema.columnIndexByField.get('availableHours')).toBe(3)
    }
  })

  it('selects the only matching worksheet among several', () => {
    const result = detectSchema(
      [
        { sheetName: 'Other', rows: [['a', 'b']] },
        { sheetName: 'Real', rows: [header] },
      ],
      AVAILABILITY_PROFILE,
      25,
    )
    expect(result.ok && result.schema.sheetName).toBe('Real')
  })

  it('reports ambiguous sheets, ambiguous headers and missing schema', () => {
    const sheet = { sheetName: 'A', rows: [header] }
    const ambiguousSheet = detectSchema([sheet, { ...sheet, sheetName: 'B' }], AVAILABILITY_PROFILE, 25)
    expect(!ambiguousSheet.ok && ambiguousSheet.issues[0]?.code).toBe('AMBIGUOUS_SHEET')

    const duplicate = detectSchema([{ sheetName: 'A', rows: [[...header, 'date']] }], AVAILABILITY_PROFILE, 25)
    expect(!duplicate.ok && duplicate.issues[0]?.code).toBe('AMBIGUOUS_HEADER')

    const none = detectSchema([{ sheetName: 'A', rows: [['x', 'y']] }], AVAILABILITY_PROFILE, 25)
    expect(!none.ok && none.issues[0]?.code).toBe('SCHEMA_NOT_FOUND')
  })

  it('does not look beyond the header scan window', () => {
    const rows = [...Array.from({ length: 30 }, () => ['x']), header]
    expect(detectSchema([{ sheetName: 'A', rows }], AVAILABILITY_PROFILE, 25).ok).toBe(false)
  })
})
