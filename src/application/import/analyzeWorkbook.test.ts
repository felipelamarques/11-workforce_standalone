import { describe, expect, it } from 'vitest'
import { DEFAULT_IMPORT_LIMITS } from '../../domain/spreadsheet/limits.ts'
import {
  ALLOCATION_CONTRACT,
  ALLOCATION_CONTRACT_PROFILE,
  AVAILABILITY_CONTRACT,
  MAPPING_WORKBOOK_CONTRACT,
  OVERVIEW_CONTRACT,
  OVERVIEW_FULL_PROFILE,
} from '../../domain/spreadsheet/profiles.ts'
import type { CellValue, SourceProfile, TableContract, WorkbookContract } from '../../domain/spreadsheet/types.ts'
import { ImportCancelledError } from './analyzeSource.ts'
import { analyzeWorkbook } from './analyzeWorkbook.ts'
import type { OpenWorkbook, SpreadsheetReader } from '../ports/spreadsheetReader.ts'
import { normalizeIdentifierKey } from '../../domain/spreadsheet/identifiers.ts'

interface FakeSheet {
  readonly rows: readonly (readonly CellValue[])[]
}

interface FakeWorkbookInfo {
  readonly opens: number
  readonly probes: ReadonlyMap<string, number>
  readonly closed: boolean
}

function fakeReader(
  sheets: Readonly<Record<string, FakeSheet>>,
  onReadComplete?: (sheet: string) => void,
): { readonly reader: SpreadsheetReader; readonly info: () => FakeWorkbookInfo } {
  let opens = 0
  let closed = false
  const probes = new Map<string, number>()
  const reader: SpreadsheetReader = {
    open: () => {
      opens += 1
      const workbook: OpenWorkbook = {
        format: 'xlsx',
        sheetNames: Object.keys(sheets),
        probe: (sheetName, maxRows) => {
          probes.set(sheetName, (probes.get(sheetName) ?? 0) + 1)
          return Promise.resolve((sheets[sheetName]?.rows ?? []).slice(0, maxRows))
        },
        async *readRows(request) {
          const rows = sheets[request.sheetName]?.rows ?? []
          const data = rows.slice(request.firstRowIndex)
          for (let index = 0; index < data.length; index += request.batchSize) {
            const batch = data.slice(index, index + request.batchSize)
            yield {
              firstRow: request.firstRowIndex + index + 1,
              dateSystem: '1900',
              rows: batch.map((row) => request.columns.map((column) => row[column] ?? null)),
            }
          }
          onReadComplete?.(request.sheetName)
        },
        metrics: () => ({ parseMs: 0 }),
        close: () => {
          closed = true
        },
      }
      return Promise.resolve({ ok: true, workbook })
    },
  }
  return { reader, info: () => ({ opens, probes, closed }) }
}

const input = { name: 'synthetic.xlsx', size: 1, read: () => Promise.resolve(new ArrayBuffer(1)) }
const options = { limits: DEFAULT_IMPORT_LIMITS, batchSize: 2 }

const table = (id: string, required: boolean, fields: readonly { field: string; type?: 'date' | 'id' | 'number' | 'text' }[]): TableContract => ({
  id,
  required,
  columns: fields.map(({ field, type = 'text' }) => ({
    field,
    aliases: [field],
    type,
    required: true,
    nullable: false,
  })),
})

const singleContract = (profile: SourceProfile, id = profile.id): WorkbookContract => ({
  id,
  version: '1',
  tables: [{ id, required: true, columns: profile.columns }],
})

describe('analyzeWorkbook', () => {
  it('opens once, probes worksheets once, maps reordered columns and permits an absent optional table', async () => {
    const contract: WorkbookContract = {
      id: 'work',
      version: '1',
      tables: [
        table('first', true, [{ field: 'key' }, { field: 'amount', type: 'number' }]),
        table('optional', false, [{ field: 'note' }]),
      ],
    }
    const fake = fakeReader({
      'Renamed sheet': { rows: [['Extra', 'Amount', 'Key'], ['x', 0, '00123']] },
      Documentation: { rows: [['Notes'], ['text']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, contract, options)
    expect(result.ok).toBe(true)
    expect(fake.info().opens).toBe(1)
    expect([...fake.info().probes.values()]).toEqual([1, 1])
    expect(fake.info().closed).toBe(true)
    if (result.ok) {
      expect(result.summary.tables).toHaveLength(1)
      expect(result.summary.tables[0]).toMatchObject({ tableId: 'first', sheetName: 'Renamed sheet', rowsAccepted: 1 })
      expect(result.stores.get('first')?.valueAt(0, 0)).toBe('00123')
      expect(result.stores.get('first')?.valueAt(1, 0)).toBe(0)
      expect(result.stores.get('first')?.sourceRowAt(0)).toBe(2)
    }
  })

  it('does not return partial success when a mandatory logical table is empty', async () => {
    const contract: WorkbookContract = {
      id: 'work',
      version: '1',
      tables: [
        table('one', true, [{ field: 'first' }]),
        table('two', true, [{ field: 'second' }]),
      ],
    }
    const fake = fakeReader({
      A: { rows: [['first'], ['value']] },
      B: { rows: [['second']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, contract, options)
    expect(!result.ok && result.issues[0]?.code).toBe('EMPTY_REQUIRED_TABLE')
    expect(fake.info().closed).toBe(true)
  })

  it('enforces a workbook-wide row limit across logical tables', async () => {
    const contract: WorkbookContract = {
      id: 'work',
      version: '1',
      tables: [
        table('one', true, [{ field: 'first' }]),
        table('two', true, [{ field: 'second' }]),
      ],
    }
    const fake = fakeReader({
      A: { rows: [['first'], ['a'], ['b']] },
      B: { rows: [['second'], ['c'], ['d']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, contract, {
      limits: { ...DEFAULT_IMPORT_LIMITS, maxRows: 3 },
    })
    expect(!result.ok && result.issues[0]?.code).toBe('ROW_LIMIT_EXCEEDED')
    expect(fake.info().closed).toBe(true)
  })

  it('preserves null allocation project names and reports them without rejecting records', async () => {
    const fake = fakeReader({
      Allocations: {
        rows: [
          ['Project Name', 'Date', 'Employee ID', 'Scheduled Hours'],
          [null, 45352, '000123', -0.5],
        ],
      },
    })
    const result = await analyzeWorkbook(fake.reader, input, singleContract(ALLOCATION_CONTRACT_PROFILE, 'allocation'), options)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.summary.tables[0]?.rowsAccepted).toBe(1)
      expect(result.summary.tables[0]?.issues[0]).toMatchObject({
        code: 'MISSING_VALUE',
        count: 1,
        samples: [expect.objectContaining({ severity: 'warning', column: 'projectName' })],
      })
      expect(result.summary.tables[0]).toMatchObject({
        recordsRead: 1,
        recordsRetained: 1,
        recordsRejected: 0,
        recordsWithWarnings: 1,
        warningOccurrences: 1,
      })
      expect(result.stores.get('allocation')?.valueAt(
        result.stores.get('allocation')?.columnIndex('projectName') ?? -1,
        0,
      )).toBeNull()
      expect(result.stores.get('allocation')?.valueAt(
        result.stores.get('allocation')?.columnIndex('scheduledHours') ?? -1,
        0,
      )).toBe(-0.5)
    }
  })

  it('warns and retains a missing availability value while preserving numeric zero', async () => {
    const missing = await analyzeWorkbook(
      fakeReader({ Data: { rows: [['Date', 'Employee ID', 'Available Hours'], [45352, 'E1', null]] } }).reader,
      input,
      AVAILABILITY_CONTRACT,
      options,
    )
    expect(missing.ok).toBe(true)
    if (missing.ok) {
      const store = missing.stores.get('availability')
      expect(missing.summary.tables[0]).toMatchObject({
        rowsAccepted: 1,
        rowsRejected: 0,
        recordsWithWarnings: 1,
        warningOccurrences: 1,
      })
      expect(missing.summary.tables[0]?.issues).toContainEqual(expect.objectContaining({
        code: 'MISSING_VALUE',
        samples: [expect.objectContaining({ severity: 'warning', column: 'availableHours' })],
      }))
      expect(store?.valueAt(store.columnIndex('availableHours'), 0)).toBeNull()
    }

    const zero = await analyzeWorkbook(
      fakeReader({ Data: { rows: [['Date', 'Employee ID', 'Available Hours'], [45352, 'E1', 0]] } }).reader,
      input,
      AVAILABILITY_CONTRACT,
      options,
    )
    expect(zero.ok).toBe(true)
    if (zero.ok) {
      expect(zero.summary.tables[0]).toMatchObject({ warningOccurrences: 0, recordsWithWarnings: 0 })
      expect(zero.stores.get('availability')?.valueAt(
        zero.stores.get('availability')?.columnIndex('availableHours') ?? -1,
        0,
      )).toBe(0)
    }
  })

  it('does not report fully blank worksheet rows as business records with warnings', async () => {
    const result = await analyzeWorkbook(
      fakeReader({
        Data: {
          rows: [
            ['Date', 'Employee ID', 'Available Hours'],
            [45352, 'E1', 0],
            [null, null, null],
          ],
        },
      }).reader,
      input,
      AVAILABILITY_CONTRACT,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.summary.tables[0]).toMatchObject({
        rowsRead: 2,
        rowsBlank: 1,
        recordsRead: 1,
        recordsRetained: 1,
        recordsRejected: 0,
        recordsWithWarnings: 0,
        warningOccurrences: 0,
      })
    }
  })

  it('retains a business row with multiple missing values and counts warning occurrences separately', async () => {
    const result = await analyzeWorkbook(
      fakeReader({
        Data: {
          rows: [
            ['Date', 'Employee ID', 'Scheduled Hours', 'Project Name', 'Project Type'],
            [null, null, null, null, 'Internal'],
          ],
        },
      }).reader,
      input,
      ALLOCATION_CONTRACT,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const summary = result.summary.tables[0]
      expect(summary).toMatchObject({
        recordsRead: 1,
        recordsRetained: 1,
        recordsRejected: 0,
        recordsWithWarnings: 1,
        warningOccurrences: 4,
      })
      expect(summary?.issues).toContainEqual(expect.objectContaining({ code: 'MISSING_VALUE', count: 4 }))
      const store = result.stores.get('allocation')
      for (const field of ['date', 'employeeId', 'scheduledHours', 'projectName']) {
        expect(store?.valueAt(store.columnIndex(field), 0)).toBeNull()
      }
    }
  })

  it('retains repeated Allocation records as independent legitimate rows', async () => {
    const allocationRow: CellValue[] = [45352, 'E1', 8, 'Project A', 'Internal']
    const result = await analyzeWorkbook(
      fakeReader({
        Data: {
          rows: [
            ['Date', 'Employee ID', 'Scheduled Hours', 'Project Name', 'Project Type'],
            allocationRow,
            allocationRow,
          ],
        },
      }).reader,
      input,
      ALLOCATION_CONTRACT,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.stores.get('allocation')?.length).toBe(2)
      expect(result.summary.tables[0]).toMatchObject({
        recordsRead: 2,
        recordsRetained: 2,
        recordsRejected: 0,
        recordsWithWarnings: 0,
        warningOccurrences: 0,
      })
    }
  })

  it('keeps equivalent employee identifiers valid across independent source contracts', async () => {
    const availability = await analyzeWorkbook(
      fakeReader({ Data: { rows: [['Date', 'Employee ID', 'Available Hours'], [45352, '000123', 0]] } }).reader,
      input,
      AVAILABILITY_CONTRACT,
      options,
    )
    const allocation = await analyzeWorkbook(
      fakeReader({
        Data: { rows: [['Project Name', 'Date', 'Employee ID', 'Scheduled Hours'], [null, 45352, '123', -1]] },
      }).reader,
      input,
      ALLOCATION_CONTRACT,
      options,
    )
    expect(availability.ok).toBe(true)
    expect(allocation.ok).toBe(true)
    expect(normalizeIdentifierKey('000123')).toBe(normalizeIdentifierKey('123'))
  })

  it('supports nullable Overview numeric fields without replacing null, zero, negative or ratio values', async () => {
    const headers = OVERVIEW_FULL_PROFILE.columns.map((column) => column.aliases[0] ?? column.field)
    const values: CellValue[] = OVERVIEW_FULL_PROFILE.columns.map((column) => {
      switch (column.field) {
        case 'startDate': return 45352
        case 'endDate': return 45382
        case 'employeeId': return 'E1'
        case 'scheduledHours': return 0
        case 'chargedHours': return -1.5
        case 'scheduledRatio': return 1.25
        case 'chargedRatio': return '125%'
        default: return null
      }
    })
    const result = await analyzeWorkbook(
      fakeReader({ Overview: { rows: [headers, values] } }).reader,
      input,
      OVERVIEW_CONTRACT,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const store = result.stores.get('overview')
      expect(result.summary.tables[0]?.rowsAccepted).toBe(1)
      expect([...(result.summary.tables[0]?.months ?? [])]).toEqual([['2024-03', 1]])
      expect(store?.valueAt(store.columnIndex('scheduledInternalHours'), 0)).toBeNull()
      expect(store?.valueAt(store.columnIndex('scheduledHours'), 0)).toBe(0)
      expect(store?.valueAt(store.columnIndex('chargedHours'), 0)).toBe(-1.5)
      expect(store?.valueAt(store.columnIndex('scheduledRatio'), 0)).toBe(1.25)
      expect(store?.valueAt(store.columnIndex('chargedRatio'), 0)).toBe(1.25)
    }
  })

  it('warns for a missing Overview reporting number but not an irrelevant descriptive value', async () => {
    const headers = OVERVIEW_FULL_PROFILE.columns.map((column) => column.aliases[0] ?? column.field)
    const values: CellValue[] = OVERVIEW_FULL_PROFILE.columns.map((column) => {
      if (['employeeName', 'employeeStatus', 'performanceManager', 'scheduledInternalHours'].includes(column.field)) return null
      if (column.type === 'date') return 45352
      if (column.type === 'id') return 'E1'
      if (column.type === 'text') return 'Value'
      return 0
    })
    const result = await analyzeWorkbook(
      fakeReader({ Overview: { rows: [headers, values] } }).reader,
      input,
      OVERVIEW_CONTRACT,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const summary = result.summary.tables[0]
      expect(summary).toMatchObject({
        rowsAccepted: 1,
        rowsRejected: 0,
        recordsWithWarnings: 1,
        warningOccurrences: 1,
      })
      expect(summary?.issues).toContainEqual(expect.objectContaining({
        code: 'MISSING_VALUE',
        samples: [expect.objectContaining({ column: 'scheduledInternalHours', severity: 'warning' })],
      }))
      const store = result.stores.get('overview')
      expect(store?.valueAt(store.columnIndex('employeeName'), 0)).toBeNull()
      expect(store?.valueAt(store.columnIndex('employeeStatus'), 0)).toBeNull()
      expect(store?.valueAt(store.columnIndex('performanceManager'), 0)).toBeNull()
      expect(store?.valueAt(store.columnIndex('scheduledInternalHours'), 0)).toBeNull()
      expect(store?.valueAt(store.columnIndex('scheduledHours'), 0)).toBe(0)
    }
  })

  it('blocks mapping conflicts while allowing optional mapping tables to be absent', async () => {
    const fake = fakeReader({
      Areas: {
        rows: [
          ['Profit Center Description', 'Area'],
          ['00123 North', 'North'],
          ['00123 Alternate', 'South'],
        ],
      },
      Projects: {
        rows: [
          ['Project Name', 'Internal Category'],
          ['Café, Alpha', 'Generic'],
        ],
      },
      Notes: { rows: [['Documentation']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, MAPPING_WORKBOOK_CONTRACT, options)
    expect(!result.ok && result.issues).toContainEqual(expect.objectContaining({
      code: 'CONFLICTING_MAPPING',
      fileName: 'synthetic.xlsx',
      table: 'area-mapping',
      sheet: 'Areas',
      row: 3,
      relatedRows: [2, 3],
    }))
    expect(fake.info().opens).toBe(1)
    expect(fake.info().closed).toBe(true)
  })

  it('preserves repeated identical mapping records and reports them as non-blocking duplicates', async () => {
    const fake = fakeReader({
      Areas: {
        rows: [
          ['Profit Center Description', 'Area'],
          ['00123 North', 'North'],
          ['00123 North repeated', 'North'],
        ],
      },
      Projects: { rows: [['Project Name', 'Internal Category'], ['Alpha', 'Generic']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, MAPPING_WORKBOOK_CONTRACT, options)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const areaStore = result.stores.get('area-mapping')
      expect(areaStore?.length).toBe(2)
      expect(areaStore?.valueAt(areaStore.columnIndex('profitCenterDescription'), 0)).toBe('00123 North')
      expect(areaStore?.valueAt(areaStore.columnIndex('profitCenterDescription'), 1)).toBe('00123 North repeated')
      expect(result.summary.issues).toContainEqual(expect.objectContaining({
        code: 'DUPLICATE_BUSINESS_KEY',
        count: 1,
        samples: [expect.objectContaining({
          fileName: 'synthetic.xlsx',
          table: 'area-mapping',
          relatedRows: [2, 3],
        })],
      }))
      expect(result.summary.issues.some((issue) => issue.code === 'CONFLICTING_MAPPING')).toBe(false)
    }
  })

  it('keeps structural blocking behavior when issue samples are capped to zero', async () => {
    const fake = fakeReader({
      Areas: {
        rows: [
          ['Profit Center Description', 'Area'],
          ['00123 North', 'North'],
          ['00123 Alternate', 'South'],
        ],
      },
      Projects: { rows: [['Project Name', 'Internal Category'], ['Alpha', 'Generic']] },
    })
    const result = await analyzeWorkbook(fake.reader, input, MAPPING_WORKBOOK_CONTRACT, {
      limits: { ...DEFAULT_IMPORT_LIMITS, maxIssueSamplesPerCode: 0 },
    })
    expect(!result.ok).toBe(true)
    if (!result.ok) {
      expect(result.issues).toEqual([])
      expect(result.diagnostics.find((diagnostic) => diagnostic.code === 'CONFLICTING_MAPPING')?.count).toBe(1)
    }
    expect(fake.info().closed).toBe(true)
  })

  it('preserves confirmed suggestions with blank description and confirmation fields', async () => {
    const fake = fakeReader({
      Areas: { rows: [['Profit Center Description', 'Area'], ['00123 North', 'North']] },
      Projects: { rows: [['Project Name', 'Internal Category'], ['Alpha', 'Generic']] },
      Suggestions: { rows: [['Mapping Key', 'Description', 'Confirmed Area'], ['alpha', null, null]] },
    })
    const result = await analyzeWorkbook(fake.reader, input, MAPPING_WORKBOOK_CONTRACT, options)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const suggestions = result.stores.get('confirmed-suggestions')
      expect(suggestions?.length).toBe(1)
      expect(suggestions?.valueAt(suggestions.columnIndex('description'), 0)).toBeNull()
      expect(suggestions?.valueAt(suggestions.columnIndex('confirmedArea'), 0)).toBeNull()
      expect(result.summary.tables.find((table) => table.tableId === 'confirmed-suggestions')).toMatchObject({
        recordsRetained: 1,
        recordsWithWarnings: 0,
        warningOccurrences: 0,
      })
    }
  })

  it('warns on exact Overview duplicates, retains every record and accepts different date ranges', async () => {
    const overview = table('overview', true, [
      { field: 'startDate', type: 'date' },
      { field: 'endDate', type: 'date' },
      { field: 'employeeId', type: 'id' },
    ])
    const contract: WorkbookContract = { id: 'overview', version: '1', tables: [overview] }
    const rows: CellValue[][] = [
      ['startDate', 'endDate', 'employeeId'],
      [45352, 45382, '000123'],
      [45383, 45412, '123'],
    ]
    const acrossMonths = await analyzeWorkbook(fakeReader({ Overview: { rows } }).reader, input, contract, options)
    expect(acrossMonths.ok).toBe(true)

    const duplicates = await analyzeWorkbook(
      fakeReader({ Overview: { rows: [...rows, [45352, 45382, '123']] } }).reader,
      input,
      contract,
      options,
    )
    expect(duplicates.ok).toBe(true)
    if (duplicates.ok) {
      const summary = duplicates.summary.tables[0]
      expect(summary).toMatchObject({
        rowsAccepted: 3,
        rowsRejected: 0,
        recordsRetained: 3,
        recordsWithWarnings: 2,
        warningOccurrences: 1,
      })
      expect(summary?.issues).toContainEqual(expect.objectContaining({
        code: 'DUPLICATE_BUSINESS_KEY',
        count: 1,
        samples: [expect.objectContaining({
          severity: 'warning',
          row: 4,
          relatedRows: [2, 4],
          identifierMatch: 'normalized-equivalent',
        })],
      }))
      expect(duplicates.stores.get('overview')?.length).toBe(3)
    }
  })

  it('cancels between logical tables and closes the one workbook session', async () => {
    const controller = new AbortController()
    const contract: WorkbookContract = {
      id: 'work',
      version: '1',
      tables: [
        table('one', true, [{ field: 'first' }]),
        table('two', true, [{ field: 'second' }]),
      ],
    }
    const fake = fakeReader(
      { A: { rows: [['first'], ['a']] }, B: { rows: [['second'], ['b']] } },
      () => controller.abort(),
    )
    await expect(analyzeWorkbook(fake.reader, input, contract, { ...options, signal: controller.signal }))
      .rejects.toBeInstanceOf(ImportCancelledError)
    expect(fake.info().opens).toBe(1)
    expect(fake.info().closed).toBe(true)
  })
})
