import type { WorkbookImportSummary, WorkbookTableSummary } from './analyzeWorkbook.ts'

// Shared metadata for the application and Worker protocol; no stores or raw cells.
export interface RetainedTableSummary extends Omit<WorkbookTableSummary, 'months'> {
  readonly months: readonly (readonly [string, number])[]
  readonly storeBytes: number
  readonly outputChecksum: string
}

export interface RetainedWorkbookSummary extends Omit<WorkbookImportSummary, 'tables'> {
  readonly kind: 'workbook-contract'
  readonly tables: readonly RetainedTableSummary[]
}
