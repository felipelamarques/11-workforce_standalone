import { ImportBusyError } from '../../domain/sources/importBusyError.ts'
import type { SourceRole } from '../../domain/sources/sourceRole.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../domain/spreadsheet/limits.ts'
import type { ImportIssue, IssueCode, WorkbookContract } from '../../domain/spreadsheet/types.ts'
import { ImportCancelledError, type IssueSummary } from '../import/analyzeSource.ts'
import type { ReadonlyRecordStore } from '../import/recordStore.ts'
import type { ImportFile, SourceImportPort, SourceImportResult } from './SourceImportPort.ts'
import { DEFAULT_SOURCE_CONTRACTS, type SourceContracts } from './sourceContracts.ts'
import { SourceRegistry, type RegistrySnapshot } from './SourceRegistry.ts'

interface Operation {
  readonly id: number
  readonly role: SourceRole
  readonly generation: number
  readonly revision: number
  readonly controller: AbortController
  invalidatedAs?: 'cancelled' | 'superseded'
}

export type ImportOutcome = 'committed' | 'failed' | 'cancelled' | 'superseded'

function issue(code: IssueCode, message: string, fileName: string): ImportIssue {
  return { severity: 'fatal', code, message, fileName }
}

// Also stops waiting for an adapter that ignores cancellation. Such a late result
// has no path to the registry; its buffers become eligible for garbage collection.
function abortable<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(new ImportCancelledError())
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => {
      signal.removeEventListener('abort', cancel)
      reject(new ImportCancelledError())
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      start().then(
        (value) => { signal.removeEventListener('abort', cancel); resolve(value) },
        (error: unknown) => { signal.removeEventListener('abort', cancel); reject(error) },
      )
    } catch (error) {
      signal.removeEventListener('abort', cancel)
      reject(error)
    }
  })
}

function checkResult(result: Extract<SourceImportResult, { ok: true }>, contract: WorkbookContract, fileName: string): void {
  const { summary, stores } = result
  const ids = new Set(summary.tables.map((table) => table.tableId))
  if (result.contractId !== contract.id || result.contractVersion !== contract.version ||
      summary.fileName !== fileName || ids.size !== summary.tables.length ||
      ids.size !== stores.size || ids.size === 0 ||
      contract.tables.some((table) => table.required && !ids.has(table.id))) throw new Error('Incomplete source.')
  for (const table of summary.tables) {
    const store = stores.get(table.tableId)
    if (!contract.tables.some((definition) => definition.id === table.tableId) ||
      !store || store.length !== table.recordsRetained ||
      !Number.isSafeInteger(table.storeBytes) || table.storeBytes < 0) throw new Error('Invalid source metadata.')
  }
}

// One manager per session, one shared Worker port, no React or persistent storage.
export class ImportManager {
  private readonly registry = new SourceRegistry()
  private readonly port: SourceImportPort
  private readonly contracts: SourceContracts
  private readonly now: () => number
  private active: Operation | undefined
  private nextOperationId = 1

  constructor(port: SourceImportPort, contracts: SourceContracts = DEFAULT_SOURCE_CONTRACTS, now = Date.now) {
    this.port = port
    this.contracts = structuredClone(contracts)
    this.now = now
  }

  readonly getSnapshot = (): RegistrySnapshot => this.registry.getSnapshot()
  readonly subscribe = (listener: () => void): (() => void) => this.registry.subscribe(listener)

  getStore(role: SourceRole, tableId: string): ReadonlyRecordStore | undefined {
    return this.registry.getStore(role, tableId)
  }

  async importSource(role: SourceRole, file: ImportFile): Promise<ImportOutcome> {
    const snapshot = this.registry.getSnapshot()
    if (this.active || snapshot.activeRole !== null) throw new ImportBusyError()
    const operation: Operation = {
      id: this.nextOperationId++, role, generation: snapshot.generation,
      revision: snapshot.sources[role].revision, controller: new AbortController(),
    }
    const { signal } = operation.controller
    const fileName = file.name
    const fileBytes = file.size
    const contract = this.contracts[role]
    this.active = operation
    this.registry.begin(role, { kind: 'running', operationId: operation.id, fileName, fileBytes, startedAt: this.now() })

    try {
      if (!Number.isSafeInteger(fileBytes) || fileBytes < 0 || fileBytes > DEFAULT_IMPORT_LIMITS.maxFileBytes) {
        return this.fail(operation, [issue('FILE_TOO_LARGE', 'The file size exceeds the import limit.', fileName)])
      }
      if (fileBytes === 0) return this.fail(operation, [issue('EMPTY_FILE', 'The file is empty.', fileName)])
      if (!/\.(xls|xlsx)$/i.test(fileName)) {
        return this.fail(operation, [issue('UNSUPPORTED_EXTENSION', 'Only .xls and .xlsx files are supported.', fileName)])
      }
      const buffer = await abortable(signal, () => file.read(signal))
      if (!this.isCurrent(operation)) return this.obsoleteOutcome(operation)
      if (buffer.byteLength !== fileBytes) throw new Error('File size changed during read.')
      const result = await abortable(signal, () => this.port.importWorkbook(fileName, buffer, contract, signal))
      if (!this.isCurrent(operation)) return this.obsoleteOutcome(operation)
      if (!result.ok) return this.fail(operation, result.issues, result.diagnostics ?? [])
      checkResult(result, contract, fileName)
      // Release the global operation before notifying subscribers of the atomic commit.
      this.active = undefined
      try {
        this.registry.commit(role, operation.id, result, this.now())
      } catch {
        // If metadata allocation fails before ownership changes, keep the old source.
        this.registry.fail(role, operation.id, [issue('RESOURCE_EXHAUSTED', 'The result could not be retained.', fileName)], [], this.now())
        return 'failed'
      }
      return 'committed'
    } catch (error) {
      if (!this.isCurrent(operation)) return this.obsoleteOutcome(operation)
      if (error instanceof ImportCancelledError || signal.aborted) {
        this.cancel(role)
        return 'cancelled'
      }
      // Unexpected internal error text is deliberately not surfaced (could include cells).
      return this.fail(operation, [issue('READ_FAILED', 'The import could not be completed.', fileName)])
    }
  }

  cancel(role: SourceRole): boolean {
    const operation = this.active
    if (!operation || operation.role !== role) return false
    this.active = undefined
    operation.invalidatedAs = 'cancelled'
    operation.controller.abort()
    this.registry.cancel(role, operation.id, this.now())
    return true
  }

  remove(role: SourceRole): void {
    this.invalidate(role)
    this.registry.remove(role)
  }

  reset(): void {
    this.invalidate()
    this.registry.reset()
  }

  // Worker disposal does not remove previously committed stores. The adapter can
  // recreate a worker on the next import, just as it does after cancellation.
  dispose(): void {
    const operation = this.active
    if (operation) {
      this.active = undefined
      operation.invalidatedAs = 'cancelled'
      operation.controller.abort()
    }
    try { this.port.dispose() }
    finally {
      if (operation) this.registry.cancel(operation.role, operation.id, this.now())
    }
  }

  private invalidate(role?: SourceRole): void {
    const operation = this.active
    if (operation && (role === undefined || operation.role === role)) {
      this.active = undefined
      operation.invalidatedAs = 'superseded'
      operation.controller.abort()
    }
  }

  private isCurrent(operation: Operation): boolean {
    const snapshot = this.registry.getSnapshot()
    const source = snapshot.sources[operation.role]
    return this.active === operation && snapshot.generation === operation.generation &&
      source.revision === operation.revision && source.attempt.kind === 'running' &&
      source.attempt.operationId === operation.id
  }

  private obsoleteOutcome(operation: Operation): ImportOutcome {
    return operation.invalidatedAs ?? 'superseded'
  }

  private fail(operation: Operation, issues: readonly ImportIssue[], diagnostics: readonly IssueSummary[] = []): ImportOutcome {
    if (!this.isCurrent(operation)) return this.obsoleteOutcome(operation)
    this.active = undefined
    this.registry.fail(operation.role, operation.id, issues, diagnostics, this.now())
    return 'failed'
  }
}
