import { describe, expect, it } from 'vitest'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS, type ImportLimits } from '../../src/domain/spreadsheet/limits.ts'
import { ALLOCATION_PROFILE, AVAILABILITY_PROFILE } from '../../src/domain/spreadsheet/profiles.ts'
import { SheetJsReader, type SheetJsReaderConfig } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { buildWorkbook, SERIAL_2024_03_01, toInput, type FixtureCell } from '../fixtures/workbookBuilder.ts'

const HEADER = ['Notes', 'Employee ID', 'Date', 'Available Hours']
const DATA: FixtureCell[][] = [
  ['a', '00123', SERIAL_2024_03_01, 8],
  ['b', 'E-9', SERIAL_2024_03_01 + 1, 0],
  [null, null, null, null],
  ['c', 77, SERIAL_2024_03_01 + 2, -4],
  ['d', 'E-9', '2024-03-04', 6.5],
  ['e', 'E-9', 'garbage', 1],
]

const CONFIGS: Record<string, SheetJsReaderConfig> = {
  default: { dense: false, selective: false, lean: false },
  dense: { dense: true, selective: false, lean: false },
  selective: { dense: true, selective: true, lean: false },
  lean: { dense: true, selective: true, lean: true },
}

const run = (name: string, bytes: Uint8Array, config: SheetJsReaderConfig, limits: ImportLimits = DEFAULT_IMPORT_LIMITS, profile = AVAILABILITY_PROFILE) =>
  analyzeSource(new SheetJsReader(config), toInput(name, bytes), profile, { limits, batchSize: 2 })

describe('SheetJsReader across formats and configurations', () => {
  const sheets = [
    { name: 'Cover', rows: [['nothing here']] },
    { name: 'Data', rows: [['Report title'], HEADER, ...DATA] },
  ]
  const cases = [
    ['xlsx', 'a.xlsx', buildWorkbook(sheets, { bookType: 'xlsx' }), 'xlsx'],
    ['xlsx content with .xls name', 'a.xls', buildWorkbook(sheets, { bookType: 'xlsx' }), 'xls-ooxml'],
    ['biff8', 'a.xls', buildWorkbook(sheets, { bookType: 'biff8' }), 'xls-biff'],
  ] as const

  for (const [label, fileName, bytes, format] of cases) {
    for (const [configName, config] of Object.entries(CONFIGS)) {
      it(`reads ${label} with ${configName} config`, async () => {
        const result = await run(fileName, bytes, config)
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.summary.format).toBe(format)
        expect(result.summary.sheetName).toBe('Data')
        expect(result.summary.headerRow).toBe(2)
        expect(result.summary).toMatchObject({ rowsAccepted: 4, rowsRejected: 1, rowsBlank: 1 })
        expect([...result.summary.months]).toEqual([['2024-03', 4]])
        expect(result.summary.issues.map((i) => i.code)).toEqual(['INVALID_DATE'])
        const hours = result.store.columnIndex('availableHours')
        expect(Array.from({ length: result.store.length }, (_, i) => result.store.valueAt(hours, i))).toEqual([8, 0, -4, 6.5])
        const id = result.store.columnIndex('employeeId')
        expect(result.store.valueAt(id, 0)).toBe('00123')
        expect(result.store.valueAt(id, 2)).toBe('77')
      })
    }
  }

  it('honours the 1904 date system', async () => {
    const rows = [['Date', 'Employee ID', 'Available Hours'], [SERIAL_2024_03_01 - 1462, 'x', 1]]
    const bytes = buildWorkbook([{ name: 'Data', rows }], { date1904: true })
    for (const config of Object.values(CONFIGS)) {
      const result = await run('d.xlsx', bytes, config)
      expect(result.ok && [...result.summary.months]).toEqual([['2024-03', 1]])
    }
  })

  it('reports ambiguous worksheets', async () => {
    const rows = [['Date', 'Employee ID', 'Available Hours'], [SERIAL_2024_03_01, 'x', 1]]
    const bytes = buildWorkbook([{ name: 'A', rows }, { name: 'B', rows }])
    const result = await run('d.xlsx', bytes, CONFIGS['lean']!)
    expect(!result.ok && result.issues[0]?.code).toBe('AMBIGUOUS_SHEET')
  })

  it('supports the allocation profile with an optional column absent', async () => {
    const rows = [['Date', 'Employee ID', 'Scheduled Hours', 'Project Name'], [SERIAL_2024_03_01, 'x', 2, 'P1']]
    const bytes = buildWorkbook([{ name: 'Data', rows }])
    const result = await run('d.xlsx', bytes, CONFIGS['lean']!, DEFAULT_IMPORT_LIMITS, ALLOCATION_PROFILE)
    expect(result.ok && result.summary.rowsAccepted).toBe(1)
  })

  it('enforces row, column and sheet limits', async () => {
    const rows = [HEADER, ...DATA]
    const bytes = buildWorkbook([{ name: 'Data', rows }])
    const rowLimited = await run('d.xlsx', bytes, CONFIGS['lean']!, { ...DEFAULT_IMPORT_LIMITS, maxRows: 2 })
    expect(!rowLimited.ok && rowLimited.issues[0]?.code).toBe('ROW_LIMIT_EXCEEDED')
    const colLimited = await run('d.xlsx', bytes, CONFIGS['lean']!, { ...DEFAULT_IMPORT_LIMITS, maxColumns: 2 })
    expect(!colLimited.ok && colLimited.issues[0]?.code).toBe('COLUMN_LIMIT_EXCEEDED')
    const sheetLimited = await run('d.xlsx', bytes, CONFIGS['lean']!, { ...DEFAULT_IMPORT_LIMITS, maxSheets: 0 })
    expect(!sheetLimited.ok && sheetLimited.issues[0]?.code).toBe('TOO_MANY_SHEETS')
  })
})
