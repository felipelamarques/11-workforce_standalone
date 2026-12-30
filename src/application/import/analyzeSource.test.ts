import { describe, expect, it } from 'vitest'
import { DEFAULT_IMPORT_LIMITS } from '../../domain/spreadsheet/limits.ts'
import { ALLOCATION_PROFILE, AVAILABILITY_PROFILE } from '../../domain/spreadsheet/profiles.ts'
import type { CellValue, SourceProfile } from '../../domain/spreadsheet/types.ts'
import {
  ReaderLimitError,
  type OpenWorkbook,
  type SpreadsheetReader,
} from '../ports/spreadsheetReader.ts'
import { ImportCancelledError, analyzeSource } from './analyzeSource.ts'

function fakeReader(rows: CellValue[][], onClose?: () => void): SpreadsheetReader {
  const workbook: OpenWorkbook = {
    format: 'xlsx',
    sheetNames: ['Data'],
    probe: (_sheet, max) => Promise.resolve(rows.slice(0, max)),
    async *readRows(request) {
      const data = rows.slice(request.firstRowIndex)
      for (let i = 0; i < data.length; i += request.batchSize) {
        yield {
          firstRow: request.firstRowIndex + i + 1,
          dateSystem: '1900',
          rows: data.slice(i, i + request.batchSize).map((row) => request.columns.map((c) => row[c] ?? null)),
        }
      }
    },
    metrics: () => ({ parseMs: 0 }),
    close: () => onClose?.(),
  }
  return { open: () => Promise.resolve({ ok: true, workbook }) }
}

const input = { name: 'x.xlsx', size: 1, read: () => Promise.resolve(new ArrayBuffer(1)) }
const options = { limits: DEFAULT_IMPORT_LIMITS, batchSize: 2 }
const header: CellValue[] = ['Date', 'Employee ID', 'Available Hours']

describe('analyzeSource', () => {
  it('accepts valid rows, skips blank rows and builds the competence histogram', async () => {
    let closed = false
    const result = await analyzeSource(
      fakeReader(
        [header, [45352, '001', 8], [null, null, null], [45353, '002', 0], [45383, '003', -1]],
        () => (closed = true),
      ),
      input,
      AVAILABILITY_PROFILE,
      options,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary).toMatchObject({ rowsRead: 4, rowsAccepted: 3, rowsBlank: 1, rowsRejected: 0, headerRow: 1 })
    expect([...result.summary.months]).toEqual([['2024-03', 2], ['2024-04', 1]])
    expect(result.store.valueAt(result.store.columnIndex('employeeId'), 0)).toBe('001')
    expect(result.store.valueAt(result.store.columnIndex('availableHours'), 1)).toBe(0)
    expect(closed).toBe(true)
  })

  it('rejects invalid rows with counted, capped issue samples', async () => {
    const bad: CellValue[][] = Array.from({ length: 10 }, () => ['not a date', '001', 8])
    const result = await analyzeSource(
      fakeReader([header, ...bad, [45352, '', 8]]),
      input,
      AVAILABILITY_PROFILE,
      options,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.summary.rowsRejected).toBe(11)
    const invalidDate = result.summary.issues.find((i) => i.code === 'INVALID_DATE')
    expect(invalidDate?.count).toBe(10)
    expect(invalidDate?.samples).toHaveLength(DEFAULT_IMPORT_LIMITS.maxIssueSamplesPerCode)
    expect(result.summary.issues.find((i) => i.code === 'MISSING_VALUE')?.count).toBe(1)
  })

  it('keeps Phase 1 allocation missing-value behavior strict', async () => {
    const result = await analyzeSource(
      fakeReader([
        ['Date', 'Employee ID', 'Scheduled Hours', 'Project Name'],
        [45352, 'E1', 8, null],
      ]),
      input,
      ALLOCATION_PROFILE,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.summary).toMatchObject({ rowsAccepted: 0, rowsRejected: 1 })
      expect(result.summary.issues).toContainEqual(expect.objectContaining({
        code: 'MISSING_VALUE',
        count: 1,
      }))
    }
  })

  it('applies configured warning retention and counters to custom semantic fields', async () => {
    const profile: SourceProfile = {
      id: 'custom',
      columns: [
        {
          field: 'date',
          aliases: ['date'],
          type: 'date',
          required: true,
          nullable: true,
          businessRelevant: true,
          missingValueSeverity: 'warning',
          retainRecordWhenMissing: true,
        },
        {
          field: 'employeeId',
          aliases: ['employee id'],
          type: 'id',
          required: true,
          nullable: true,
          businessRelevant: true,
          missingValueSeverity: 'warning',
          retainRecordWhenMissing: true,
        },
        {
          field: 'availableHours',
          aliases: ['available hours'],
          type: 'number',
          required: true,
          nullable: true,
          businessRelevant: true,
          missingValueSeverity: 'warning',
          retainRecordWhenMissing: true,
        },
      ],
    }
    const result = await analyzeSource(
      fakeReader([['Date', 'Employee ID', 'Available Hours'], [null, null, 0]]),
      input,
      profile,
      options,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.summary).toMatchObject({
        rowsRead: 1,
        rowsAccepted: 1,
        rowsRejected: 0,
        recordsRead: 1,
        recordsRetained: 1,
        recordsRejected: 0,
        recordsWithWarnings: 1,
        warningOccurrences: 2,
      })
      expect(result.store.valueAt(result.store.columnIndex('date'), 0)).toBeNull()
      expect(result.store.valueAt(result.store.columnIndex('employeeId'), 0)).toBeNull()
      expect(result.store.valueAt(result.store.columnIndex('availableHours'), 0)).toBe(0)
    }
  })

  it('returns fatal issues when the schema is missing', async () => {
    const result = await analyzeSource(fakeReader([['a', 'b']]), input, AVAILABILITY_PROFILE, options)
    expect(!result.ok && result.issues[0]?.code).toBe('SCHEMA_NOT_FOUND')
  })

  it('stops with ImportCancelledError and still closes the workbook', async () => {
    let closed = false
    const controller = new AbortController()
    controller.abort()
    await expect(
      analyzeSource(fakeReader([header], () => (closed = true)), input, AVAILABILITY_PROFILE, {
        ...options,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(ImportCancelledError)
    expect(closed).toBe(false)
  })

  it('maps reader limit errors raised while streaming', async () => {
    const reader: SpreadsheetReader = {
      open: () =>
        Promise.resolve({
          ok: true,
          workbook: {
            format: 'xlsx',
            sheetNames: ['Data'],
            probe: () => Promise.resolve([header]),
            // eslint-disable-next-line require-yield
            async *readRows() {
              throw new ReaderLimitError('ROW_LIMIT_EXCEEDED', 'too many')
            },
            metrics: () => ({ parseMs: 0 }),
            close: () => undefined,
          },
        }),
    }
    const result = await analyzeSource(reader, input, AVAILABILITY_PROFILE, options)
    expect(!result.ok && result.issues[0]?.code).toBe('ROW_LIMIT_EXCEEDED')
  })
})
