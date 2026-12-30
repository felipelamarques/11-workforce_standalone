export interface CellError {
  readonly error: string
}

export type CellValue = string | number | boolean | CellError | null

export type ColumnType = 'date' | 'id' | 'text' | 'number' | 'ratio'

export interface NumericTextConfig {
  readonly decimalSeparator: '.' | ','
  readonly groupSeparator?: ',' | '.' | ' ' | '\u00a0' | '\u202f'
}

export interface ColumnSpec {
  readonly field: string
  readonly aliases: readonly string[]
  readonly type: ColumnType
  // Required means the header must exist. `nullable` independently controls blank cells.
  readonly required: boolean
  readonly nullable?: boolean
  readonly businessRelevant?: boolean
  readonly missingValueSeverity?: 'warning' | 'row-error'
  readonly retainRecordWhenMissing?: boolean
  readonly allowedValues?: readonly string[]
  readonly numericText?: NumericTextConfig
}

export interface SourceProfile {
  readonly id: string
  readonly columns: readonly ColumnSpec[]
}

export interface TableContract {
  readonly id: string
  readonly required: boolean
  readonly worksheetAliases?: readonly string[]
  readonly columns: readonly ColumnSpec[]
  readonly projectNameNormalization?: ProjectNameNormalization
}

export interface WorkbookContract {
  readonly id: string
  readonly version: string
  readonly tables: readonly TableContract[]
}

export interface ProjectNameNormalization {
  readonly caseSensitive: boolean
  readonly collapseWhitespace: boolean
}

export type DateSystem = '1900' | '1904'

export type SpreadsheetFormat = 'xlsx' | 'xls-ooxml' | 'xls-biff'

export type IssueSeverity = 'fatal' | 'blocking' | 'row-error' | 'warning'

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
  | 'AMBIGUOUS_TABLE'
  | 'AMBIGUOUS_HEADER'
  | 'MISSING_REQUIRED_TABLE'
  | 'EMPTY_REQUIRED_TABLE'
  | 'MISSING_REQUIRED_COLUMN'
  | 'DUPLICATE_BUSINESS_KEY'
  | 'CONFLICTING_MAPPING'
  | 'UNKNOWN_CATEGORY'
  | 'INVALID_CONFIGURATION'
  | 'INVALID_COMPETENCE'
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
  readonly fileName?: string
  readonly table?: string
  readonly sheet?: string
  readonly row?: number
  readonly relatedRows?: readonly number[]
  readonly identifierMatch?: 'exact' | 'normalized-equivalent'
  readonly column?: string
}
