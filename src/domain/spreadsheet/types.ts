export interface CellError {
  readonly error: string
}

export type CellValue = string | number | boolean | CellError | null

export type ColumnType = 'date' | 'id' | 'text' | 'number' | 'ratio'

export interface ColumnSpec {
  readonly field: string
  readonly aliases: readonly string[]
  readonly type: ColumnType
  readonly required: boolean
}

export interface SourceProfile {
  readonly id: string
  readonly columns: readonly ColumnSpec[]
}

export type DateSystem = '1900' | '1904'

export type SpreadsheetFormat = 'xlsx' | 'xls-ooxml' | 'xls-biff'

export type IssueSeverity = 'fatal' | 'row-error' | 'warning'

export type IssueCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_EXTENSION'
  | 'UNSUPPORTED_FORMAT'
  | 'EXTENSION_MISMATCH'
  | 'CORRUPT_FILE'
  | 'PASSWORD_PROTECTED'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'ZIP64_UNSUPPORTED'
  | 'RESOURCE_EXHAUSTED'
  | 'TOO_MANY_SHEETS'
  | 'NO_SHEETS'
  | 'COLUMN_LIMIT_EXCEEDED'
  | 'ROW_LIMIT_EXCEEDED'
  | 'SCHEMA_NOT_FOUND'
  | 'AMBIGUOUS_SHEET'
  | 'AMBIGUOUS_HEADER'
  | 'MISSING_VALUE'
  | 'INVALID_DATE'
  | 'INVALID_NUMBER'
  | 'INVALID_ID'
  | 'INVALID_TEXT'
  | 'CELL_ERROR'
  | 'CELL_TOO_LONG'
  | 'READ_FAILED'

export interface ImportIssue {
  readonly severity: IssueSeverity
  readonly code: IssueCode
  readonly message: string
  readonly sheet?: string
  readonly row?: number
  readonly column?: string
}
