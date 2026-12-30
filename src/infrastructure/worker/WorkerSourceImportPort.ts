import { RecordStore, type ReadonlyRecordStore } from '../../application/import/recordStore.ts'
import type { SourceImportPort, SourceImportResult } from '../../application/sources/SourceImportPort.ts'
import type { WorkbookContract } from '../../domain/spreadsheet/types.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../domain/spreadsheet/limits.ts'
import type { WorkerImportClient } from './WorkerImportClient.ts'

// Only this adapter translates the Worker wire format into application records.
export class WorkerSourceImportPort implements SourceImportPort {
  private readonly client: WorkerImportClient
  private readonly timeoutMs: number

  constructor(client: WorkerImportClient, timeoutMs = 120_000) {
    this.client = client
    this.timeoutMs = timeoutMs
  }

  async importWorkbook(fileName: string, buffer: ArrayBuffer, contract: WorkbookContract, signal: AbortSignal): Promise<SourceImportResult> {
    const response = await this.client.analyze({
      profileId: contract.id, profile: contract, fileName, buffer, signal,
      retainStores: true, engine: 'auto', timeoutMs: this.timeoutMs,
    })
    if (!response.ok) return { ok: false, issues: response.issues, diagnostics: response.diagnostics }
    const { summary, retention } = response
    const invalid = (): never => { throw new Error('Incomplete or invalid retained workbook result.') }
    if (!('kind' in summary) || !retention || retention.contractId !== contract.id ||
      retention.contractVersion !== contract.version || summary.fileName !== fileName ||
      retention.tables.length !== summary.tables.length || summary.tables.length === 0) {
      throw new Error('Incomplete or invalid retained workbook result.')
    }
    const stores = new Map<string, ReadonlyRecordStore>()
    let retainedRows = 0
    for (const entry of retention.tables) {
      const definition = contract.tables.find((table) => table.id === entry.tableId)
      const metadata = summary.tables.find((table) => table.tableId === entry.tableId)
      if (!definition || !metadata || stores.has(entry.tableId) || !entry.store.retainSourceRows) {
        throw new Error('Incomplete or invalid retained workbook result.')
      }
      const store = RecordStore.adoptTransfer(entry.store, definition.columns)
      if (store.length !== metadata.recordsRetained || store.length !== metadata.rowsAccepted ||
        !/^[a-f0-9]{14}$/.test(metadata.outputChecksum) || store.estimatedBytes() !== metadata.storeBytes) invalid()
      retainedRows += store.length
      if (retainedRows > DEFAULT_IMPORT_LIMITS.maxRows) invalid()
      stores.set(entry.tableId, store)
    }
    if (summary.tables.some((table) => !stores.has(table.tableId)) ||
      new Set(summary.tables.map((table) => table.tableId)).size !== summary.tables.length ||
      contract.tables.some((table) => table.required && !stores.has(table.id))) invalid()
    return { ok: true, summary, stores, contractId: retention.contractId, contractVersion: retention.contractVersion }
  }

  dispose(): void {
    this.client.dispose()
  }
}
