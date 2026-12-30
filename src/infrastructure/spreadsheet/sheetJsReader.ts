import * as XLSX from 'xlsx'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import type { CellValue, DateSystem, ImportIssue, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'
import {
  ReaderLimitError,
  type OpenResult,
  type OpenWorkbook,
  type ReadRowsRequest,
  type ReaderMetrics,
  type RowBatch,
  type SpreadsheetInput,
  type SpreadsheetReader,
} from '../../application/ports/spreadsheetReader.ts'
import { mapReadError } from './errorMapper.ts'
import { sniffContainer, supportedExtension } from './sniff.ts'
import { inspectZip } from './zipInspector.ts'

export interface SheetJsReaderConfig {
  // Dense worksheets store rows as arrays instead of an address-keyed object.
  readonly dense: boolean
  // OOXML only: parse one worksheet at a time instead of the whole workbook.
  readonly selective: boolean
  // Skips formulas, HTML, formatted text, styles and number formats.
  readonly lean: boolean
  // Passes WTF: true so SheetJS throws instead of silently dropping unreadable parts.
  readonly strict?: boolean
}

export const DEFAULT_SHEETJS_CONFIG: SheetJsReaderConfig = { dense: true, selective: true, lean: true }

type WorkSheet = XLSX.WorkSheet
type Cell = XLSX.CellObject

function parsingOptions(config: SheetJsReaderConfig): XLSX.ParsingOptions {
  return {
    type: 'array',
    dense: config.dense,
    // Ignore the declared <dimension>: a stale or understated value would silently drop rows.
    nodim: true,
    ...(config.strict === true ? { WTF: true } : {}),
    ...(config.lean
      ? { cellFormula: false, cellHTML: false, cellText: false, cellStyles: false, cellNF: false }
      : {}),
  }
}

const fatal = (code: ImportIssue['code'], message: string): OpenResult => ({
  ok: false,
  issues: [{ severity: 'fatal', code, message }],
})

function toCellValue(cell: Cell | undefined): CellValue {
  if (cell === undefined) return null
  switch (cell.t) {
    case 'n':
      return typeof cell.v === 'number' ? cell.v : null
    case 's':
      return typeof cell.v === 'string' ? cell.v : null
    case 'b':
      return typeof cell.v === 'boolean' ? cell.v : null
    case 'e':
      return { error: cell.w ?? String(cell.v) }
    default:
      return null
  }
}

function cellAt(sheet: WorkSheet, row: number, column: number): Cell | undefined {
  const data = (sheet as { '!data'?: (Cell | undefined)[][] })['!data']
  if (data !== undefined) return data[row]?.[column]
  return sheet[XLSX.utils.encode_cell({ r: row, c: column })] as Cell | undefined
}

function lastRowIndex(sheet: WorkSheet): number {
  const ref = sheet['!ref']
  return ref === undefined ? -1 : XLSX.utils.decode_range(ref).e.r
}

class SheetJsWorkbook implements OpenWorkbook {
  readonly format: SpreadsheetFormat
  readonly sheetNames: readonly string[]
  private workbook: XLSX.WorkBook | undefined
  private bytes: Uint8Array | undefined
  private parseMs: number

  private readonly config: SheetJsReaderConfig
  private readonly limits: ImportLimits
  private readonly lazy: boolean

  constructor(
    format: SpreadsheetFormat,
    config: SheetJsReaderConfig,
    limits: ImportLimits,
    bytes: Uint8Array,
    workbook: XLSX.WorkBook,
    parseMs: number,
    lazy: boolean,
  ) {
    this.format = format
    this.config = config
    this.limits = limits
    this.lazy = lazy
    this.sheetNames = [...workbook.SheetNames]
    this.workbook = workbook
    this.bytes = bytes
    this.parseMs = parseMs
  }

  private options(extra: XLSX.ParsingOptions): XLSX.ParsingOptions {
    return { ...parsingOptions(this.config), ...extra }
  }

  private timedParse(extra: XLSX.ParsingOptions): XLSX.WorkBook {
    if (this.bytes === undefined) throw new Error('Workbook is closed.')
    const start = performance.now()
    let parsed: XLSX.WorkBook
    try {
      parsed = XLSX.read(this.bytes, this.options(extra))
    } catch (error) {
      const issue = mapReadError(error)
      throw new ReaderLimitError(issue.code, issue.message)
    }
    this.parseMs += performance.now() - start
    return parsed
  }

  // SheetJS can silently drop a worksheet it failed to parse (observed with ~16M sparse cells).
  private sheetOf(book: XLSX.WorkBook, name: string): WorkSheet {
    if (!Object.hasOwn(book.Sheets, name)) {
      throw new ReaderLimitError('READ_FAILED', 'The worksheet could not be parsed (possibly too large for the parser).')
    }
    return book.Sheets[name] as WorkSheet
  }

  private dateSystemOf(book: XLSX.WorkBook): DateSystem {
    return book.Workbook?.WBProps?.date1904 === true ? '1904' : '1900'
  }

  probe(sheetName: string, maxRows: number): Promise<readonly (readonly CellValue[])[]> {
    const book = this.lazy ? this.timedParse({ sheets: sheetName, sheetRows: maxRows }) : this.workbook
    if (book === undefined) throw new Error('Workbook is closed.')
    const sheet = this.sheetOf(book, sheetName)
    const ref = sheet['!ref']
    const width = ref === undefined ? 0 : XLSX.utils.decode_range(ref).e.c + 1
    if (width > this.limits.maxColumns) {
      throw new ReaderLimitError('COLUMN_LIMIT_EXCEEDED', `Worksheet has ${width} columns.`)
    }
    const rows: CellValue[][] = []
    const last = Math.min(lastRowIndex(sheet), maxRows - 1)
    for (let r = 0; r <= last; r++) {
      const row: CellValue[] = []
      for (let c = 0; c < width; c++) row.push(toCellValue(cellAt(sheet, r, c)))
      rows.push(row)
    }
    return Promise.resolve(rows)
  }

  async *readRows(request: ReadRowsRequest): AsyncGenerator<RowBatch> {
    const book = this.lazy ? this.timedParse({ sheets: request.sheetName }) : this.workbook
    if (book === undefined) throw new Error('Workbook is closed.')
    const sheet = this.sheetOf(book, request.sheetName)
    const dateSystem = this.dateSystemOf(book)
    const last = lastRowIndex(sheet)
    let nonEmpty = 0

    for (let start = request.firstRowIndex; start <= last; start += request.batchSize) {
      const end = Math.min(start + request.batchSize, last + 1)
      const rows: CellValue[][] = []
      for (let r = start; r < end; r++) {
        const row: CellValue[] = []
        let any = false
        for (const column of request.columns) {
          const value = toCellValue(cellAt(sheet, r, column))
          if (value !== null) any = true
          row.push(value)
        }
        if (any) nonEmpty += 1
        rows.push(row)
      }
      if (nonEmpty > this.limits.maxRows) {
        throw new ReaderLimitError('ROW_LIMIT_EXCEEDED', `Worksheet exceeds ${this.limits.maxRows} rows.`)
      }
      yield { firstRow: start + 1, dateSystem, rows }
    }
  }

  metrics(): ReaderMetrics {
    return { parseMs: this.parseMs }
  }

  close(): void {
    this.workbook = undefined
    this.bytes = undefined
  }
}

export class SheetJsReader implements SpreadsheetReader {
  private readonly config: SheetJsReaderConfig

  constructor(config: SheetJsReaderConfig = DEFAULT_SHEETJS_CONFIG) {
    this.config = config
  }

  async open(input: SpreadsheetInput, limits: ImportLimits): Promise<OpenResult> {
    if (input.size === 0) return fatal('EMPTY_FILE', 'The file is empty.')
    if (input.size > limits.maxFileBytes) return fatal('FILE_TOO_LARGE', 'The file exceeds the size limit.')
    const extension = supportedExtension(input.name)
    if (extension === null) return fatal('UNSUPPORTED_EXTENSION', 'Only .xls and .xlsx files are supported.')

    try {
      const bytes = new Uint8Array(await input.read())
      if (bytes.length === 0) return fatal('EMPTY_FILE', 'The file is empty.')
      const container = sniffContainer(bytes)
      if (container === null) return fatal('UNSUPPORTED_FORMAT', 'The file content is not an Excel workbook.')

      if (container === 'zip') inspectZip(bytes, limits)
      const format: SpreadsheetFormat =
        container === 'cfb' ? 'xls-biff' : extension === 'xlsx' ? 'xlsx' : 'xls-ooxml'

      const lazy = this.config.selective && container === 'zip'
      const base = parsingOptions(this.config)
      const start = performance.now()
      const workbook = XLSX.read(bytes, lazy ? { ...base, bookSheets: true } : base)
      const parseMs = performance.now() - start

      if (workbook.SheetNames.length === 0) return fatal('NO_SHEETS', 'The workbook has no worksheets.')
      if (workbook.SheetNames.length > limits.maxSheets) {
        return fatal('TOO_MANY_SHEETS', `The workbook has ${workbook.SheetNames.length} worksheets.`)
      }
      return { ok: true, workbook: new SheetJsWorkbook(format, this.config, limits, bytes, workbook, parseMs, lazy) }
    } catch (error) {
      return { ok: false, issues: [mapReadError(error)] }
    }
  }
}
