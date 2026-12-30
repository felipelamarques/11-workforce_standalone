import { describe, expect, it } from 'vitest'
import { detectSchema, detectWorkbookSchemas } from './schemaDetection.ts'
import { AVAILABILITY_PROFILE } from './profiles.ts'
import type { WorkbookContract } from './types.ts'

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

  it('detects multiple logical tables by headers and uses worksheet aliases only to resolve ambiguity', () => {
    const contract: WorkbookContract = {
      id: 'mapping',
      version: '1',
      tables: [
        {
          id: 'area',
          required: true,
          worksheetAliases: ['Area Data'],
          columns: [{ field: 'area', aliases: ['area'], type: 'text', required: true }],
        },
      ],
    }
    const result = detectWorkbookSchemas([
      { sheetName: 'Documentation', rows: [['readme']] },
      { sheetName: 'Renamed Mapping', rows: [['Area', 'extra']] },
      { sheetName: 'Area Data', rows: [['Area', 'extra']] },
    ], contract, 25)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.schemas.get('area')?.sheetName).toBe('Area Data')
  })

  it('distinguishes missing required columns and worksheets and rejects shared worksheet assignment', () => {
    const table = (id: string, fields: string[]) => ({
      id,
      required: true,
      columns: fields.map((field) => ({ field, aliases: [field], type: 'text' as const, required: true })),
    })
    const missingColumn = detectWorkbookSchemas(
      [{ sheetName: 'Partial', rows: [['key']] }],
      { id: 'x', version: '1', tables: [table('mapping', ['key', 'value'])] },
      25,
    )
    expect(!missingColumn.ok && missingColumn.issues[0]?.code).toBe('MISSING_REQUIRED_COLUMN')

    const missingTable = detectWorkbookSchemas(
      [{ sheetName: 'Documentation', rows: [['readme']] }],
      { id: 'x', version: '1', tables: [table('mapping', ['key'])] },
      25,
    )
    expect(!missingTable.ok && missingTable.issues[0]?.code).toBe('MISSING_REQUIRED_TABLE')

    const sharedSheet = detectWorkbookSchemas(
      [{ sheetName: 'Data', rows: [['key', 'value']] }],
      { id: 'x', version: '1', tables: [table('first', ['key']), table('second', ['value'])] },
      25,
    )
    expect(!sharedSheet.ok && sharedSheet.issues.some((issue) => issue.code === 'AMBIGUOUS_TABLE')).toBe(true)
  })

  it('allows an absent optional table', () => {
    const result = detectWorkbookSchemas(
      [{ sheetName: 'Required', rows: [['key']] }],
      {
        id: 'x',
        version: '1',
        tables: [
          { id: 'required', required: true, columns: [{ field: 'key', aliases: ['key'], type: 'text', required: true }] },
          { id: 'optional', required: false, columns: [{ field: 'note', aliases: ['note'], type: 'text', required: true }] },
        ],
      },
      25,
    )
    expect(result.ok && result.schemas.has('optional')).toBe(false)
  })

  it('rejects a configured alias that would assign one source column to two semantic fields', () => {
    const result = detectWorkbookSchemas(
      [{ sheetName: 'Data', rows: [['Shared']] }],
      {
        id: 'x',
        version: '1',
        tables: [{
          id: 'ambiguous',
          required: true,
          columns: [
            { field: 'first', aliases: ['shared'], type: 'text', required: true },
            { field: 'second', aliases: ['shared'], type: 'text', required: true },
          ],
        }],
      },
      25,
    )
    expect(!result.ok && result.issues[0]?.code).toBe('AMBIGUOUS_HEADER')
  })
})
