import type { ImportIssue, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'
import type { IssueSummary } from '../../application/import/analyzeSource.ts'
import type { EngineSelection, ReaderEngine } from '../spreadsheet/readerRouting.ts'
import type { SheetJsReaderConfig } from '../spreadsheet/sheetJsReader.ts'

export interface AnalyzeRequest {
  readonly type: 'analyze'
  readonly id: number
  readonly profileId: string
  // Optional in-memory profile or workbook-contract configuration; overrides profileId.
  readonly profile?: unknown
  readonly fileName: string
  readonly buffer: ArrayBuffer
  readonly config?: SheetJsReaderConfig
  // Experimental. Defaults to automatic routing by file signature.
  readonly engine?: EngineSelection
}

export interface CancelRequest {
  readonly type: 'cancel'
  readonly id: number
}

export type WorkerRequest = AnalyzeRequest | CancelRequest

// Plain structured-clone-safe summary: Maps are flattened to entry arrays.
export interface WireSummary {
  readonly fileName: string
  readonly format: SpreadsheetFormat
  readonly sheetName: string
  readonly headerRow: number
  readonly rowsRead: number
  readonly rowsAccepted: number
  readonly rowsRejected: number
  readonly rowsBlank: number
  readonly recordsRead: number
  readonly recordsRetained: number
  readonly recordsRejected: number
  readonly recordsWithWarnings: number
  readonly warningOccurrences: number
  readonly sheetsInspected: number
  readonly headerScanRows: number
  readonly months: readonly (readonly [string, number])[]
  readonly issues: readonly IssueSummary[]
  readonly timings: { readonly parseMs: number; readonly normalizeMs: number; readonly totalMs: number }
  readonly storeBytes: number
  // Deterministic digest of the normalized output; identical for any reader on the same input.
  readonly outputChecksum: string
}

export interface WireTableSummary {
  readonly tableId: string
  readonly sheetName: string
  readonly headerRow: number
  readonly rowsRead: number
  readonly rowsAccepted: number
  readonly rowsRejected: number
  readonly rowsBlank: number
  readonly recordsRead: number
  readonly recordsRetained: number
  readonly recordsRejected: number
  readonly recordsWithWarnings: number
  readonly warningOccurrences: number
  readonly months: readonly (readonly [string, number])[]
  readonly issues: readonly IssueSummary[]
  readonly storeBytes: number
  readonly outputChecksum: string
}

export interface WireWorkbookSummary {
  readonly kind: 'workbook-contract'
  readonly fileName: string
  readonly format: SpreadsheetFormat
  readonly tables: readonly WireTableSummary[]
  readonly issues: readonly IssueSummary[]
  readonly timings: { readonly parseMs: number; readonly normalizeMs: number; readonly totalMs: number }
}

export type WorkerResponse =
  | { readonly type: 'result'; readonly id: number; readonly ok: true; readonly summary: WireSummary | WireWorkbookSummary; readonly engine?: ReaderEngine }
  | { readonly type: 'result'; readonly id: number; readonly ok: false; readonly issues: readonly ImportIssue[]; readonly diagnostics?: readonly IssueSummary[]; readonly engine?: ReaderEngine }
  | { readonly type: 'cancelled'; readonly id: number }
  | { readonly type: 'failure'; readonly id: number; readonly message: string }
