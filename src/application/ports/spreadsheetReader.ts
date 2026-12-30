import type { CellValue, DateSystem, ImportIssue, IssueCode, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'

export interface SpreadsheetInput {
  readonly name: string
  readonly size: number
  read(): Promise<ArrayBuffer>
}

export interface RowBatch {
  // 1-based worksheet row number of rows[0].
  readonly firstRow: number
  readonly dateSystem: DateSystem
  // Only the requested columns, in the requested order.
  readonly rows: readonly (readonly CellValue[])[]
}

export interface ReadRowsRequest {
  readonly sheetName: string
  // 0-based index of the first data row.
  readonly firstRowIndex: number
  readonly columns: readonly number[]
  readonly batchSize: number
}

export interface ReaderMetrics {
  readonly parseMs: number
}

export interface OpenWorkbook {
  readonly format: SpreadsheetFormat
  readonly sheetNames: readonly string[]
  probe(sheetName: string, maxRows: number): Promise<readonly (readonly CellValue[])[]>
  readRows(request: ReadRowsRequest): AsyncIterable<RowBatch>
  metrics(): ReaderMetrics
  // Releases every intermediate structure held by the reader.
  close(): void
}

export type OpenResult =
  | { readonly ok: true; readonly workbook: OpenWorkbook }
  | { readonly ok: false; readonly issues: readonly ImportIssue[] }

export interface SpreadsheetReader {
  open(input: SpreadsheetInput, limits: ImportLimits): Promise<OpenResult>
}

export class ReaderLimitError extends Error {
  readonly code: IssueCode

  constructor(code: IssueCode, message: string) {
    super(message)
    this.name = 'ReaderLimitError'
    this.code = code
  }
}
