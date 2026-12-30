import type { ImportIssue, WorkbookContract } from '../../domain/spreadsheet/types.ts'
import type { IssueSummary } from '../import/analyzeSource.ts'
import type { ReadonlyRecordStore } from '../import/recordStore.ts'
import type { RetainedWorkbookSummary } from '../import/workbookSummary.ts'

export interface ImportFile {
  readonly name: string
  readonly size: number
  read(signal: AbortSignal): Promise<ArrayBuffer>
}

export type SourceImportResult =
  | {
    readonly ok: true
    readonly summary: RetainedWorkbookSummary
    readonly stores: ReadonlyMap<string, ReadonlyRecordStore>
    readonly contractId: string
    readonly contractVersion: string
  }
  | { readonly ok: false; readonly issues: readonly ImportIssue[]; readonly diagnostics?: readonly IssueSummary[] }

export interface SourceImportPort {
  importWorkbook(
    fileName: string, buffer: ArrayBuffer, contract: WorkbookContract, signal: AbortSignal,
  ): Promise<SourceImportResult>
  dispose(): void
}
