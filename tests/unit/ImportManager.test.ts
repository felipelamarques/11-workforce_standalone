import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { SOURCE_ROLES, type SourceRole } from '../../src/domain/sources/sourceRole.ts'
import { ImportBusyError } from '../../src/domain/sources/importBusyError.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import type { WorkbookContract } from '../../src/domain/spreadsheet/types.ts'
import { RecordStore } from '../../src/application/import/recordStore.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'
import type { RetainedTableSummary } from '../../src/application/import/workbookSummary.ts'
import { ImportManager } from '../../src/application/sources/ImportManager.ts'
import type { ImportFile, SourceImportPort, SourceImportResult } from '../../src/application/sources/SourceImportPort.ts'
import { DEFAULT_SOURCE_CONTRACTS } from '../../src/application/sources/sourceContracts.ts'

const file = (name = 'synthetic.xlsx', size = 4): ImportFile => ({
  name, size, read: () => Promise.resolve(new ArrayBuffer(size)),
})
function success(contract: WorkbookContract, fileName: string, seed: number): SourceImportResult {
  const stores = new Map<string, RecordStore>()
  const tables: RetainedTableSummary[] = contract.tables.filter((table) => table.required).map((table) => {
    const store = new RecordStore(table.columns, true, 8)
    store.append(table.columns.map((spec) => spec.type === 'date' || spec.type === 'number' || spec.type === 'ratio' ? seed : '000' + String(seed)), 2)
    stores.set(table.id, store)
    return {
      tableId: table.id, sheetName: 'Synthetic', headerRow: 1,
      rowsRead: 1, rowsAccepted: 1, rowsRejected: 0, rowsBlank: 0,
      recordsRead: 1, recordsRetained: 1, recordsRejected: 0,
      recordsWithWarnings: 0, warningOccurrences: 0, months: [], issues: [],
      storeBytes: store.estimatedBytes(), outputChecksum: storeChecksum(store, table.columns.map((column) => column.field)),
    }
  })
  return {
    ok: true, contractId: contract.id, contractVersion: contract.version, stores,
    summary: { kind: 'workbook-contract', fileName, format: 'xlsx', tables, issues: [],
      timings: { parseMs: 1, normalizeMs: 1, totalMs: 2 } },
  }
}
const failed: SourceImportResult = { ok: false, issues: [
  { severity: 'fatal', code: 'CORRUPT_FILE', message: 'Invalid workbook.' },
] }

interface Pending {
  readonly fileName: string
  readonly contract: WorkbookContract
  readonly signal: AbortSignal
  readonly resolve: (result: SourceImportResult) => void
  readonly reject: (error: Error) => void
}
class ControlledPort implements SourceImportPort {
  readonly pending: Pending[] = []
  disposed = 0
  importWorkbook(fileName: string, _buffer: ArrayBuffer, contract: WorkbookContract, signal: AbortSignal): Promise<SourceImportResult> {
    // Intentionally ignores abort: exercises the manager's stale-response protection.
    return new Promise((resolve, reject) => this.pending.push({ fileName, contract, signal, resolve, reject }))
  }
  dispose(): void { this.disposed++ }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const tableId = (role: SourceRole): string => DEFAULT_SOURCE_CONTRACTS[role].tables[0]!.id
function setup() {
  const port = new ControlledPort()
  const manager = new ImportManager(port)
  const begin = async (role: SourceRole, name?: string) => {
    const promise = manager.importSource(role, file(name))
    await tick()
    const request = port.pending.at(-1)!
    return { promise, request }
  }
  const complete = async (role: SourceRole, seed = 1) => {
    const { promise, request } = await begin(role)
    request.resolve(success(request.contract, request.fileName, seed))
    assert.equal(await promise, 'committed')
  }
  return { manager, port, begin, complete }
}

describe('multi-source ImportManager', () => {
  it('retains all four roles together, publishes stable metadata and never exposes stores in snapshots', async () => {
    const { manager, complete } = setup()
    const original = manager.getSnapshot()
    assert.equal(original, manager.getSnapshot())
    let notifications = 0
    const unsubscribe = manager.subscribe(() => notifications++)
    for (const role of SOURCE_ROLES) await complete(role)
    const snapshot = manager.getSnapshot()
    assert.equal(snapshot.readyCount, 4)
    assert.equal(snapshot.activeRole, null)
    assert.ok(snapshot.totalStoreBytes > 0)
    assert.ok(Object.isFrozen(snapshot.sources))
    assert.equal(notifications, 8)
    assert.equal(snapshot, manager.getSnapshot())
    for (const role of SOURCE_ROLES) {
      const entry = snapshot.sources[role]
      assert.equal(entry.status, 'ready')
      assert.equal(entry.revision, 1)
      assert.ok(!('stores' in entry))
      assert.equal(manager.getStore(role, tableId(role))?.length, 1)
    }
    assert.ok(manager.getStore('mapping', 'project-mapping'))
    assert.equal(snapshot.totalStoreBytes, SOURCE_ROLES.reduce((sum, role) => sum + snapshot.sources[role].committed!.storeBytes, 0))
    unsubscribe()
    manager.reset()
    assert.equal(notifications, 8)
  })

  for (const role of SOURCE_ROLES) {
    it('replaces ' + role + ' independently and preserves other references', async () => {
      const { manager, complete, begin } = setup()
      for (const name of SOURCE_ROLES) await complete(name)
      const before = manager.getSnapshot()
      const stores = SOURCE_ROLES.map((name) => manager.getStore(name, tableId(name)))
      const { promise, request } = await begin(role, 'replacement.xlsx')
      assert.equal(manager.getSnapshot().sources[role].status, 'replacing')
      assert.equal(manager.getSnapshot().sources[role].committed, before.sources[role].committed)
      request.resolve(success(request.contract, request.fileName, 2))
      assert.equal(await promise, 'committed')
      const after = manager.getSnapshot()
      assert.equal(after.sources[role].revision, 2)
      assert.notEqual(after.sources[role].committed?.outputChecksum, before.sources[role].committed?.outputChecksum)
      for (const [i, name] of SOURCE_ROLES.entries()) if (name !== role) {
        assert.equal(after.sources[name], before.sources[name])
        assert.equal(manager.getStore(name, tableId(name)), stores[i])
      }
    })
  }

  it('keeps a committed store and diagnostics separate after replacement failure and cancellation', async () => {
    const { manager, complete, begin } = setup()
    await complete('availability')
    const committed = manager.getSnapshot().sources.availability.committed
    const store = manager.getStore('availability', 'availability')
    const replacement = await begin('availability', 'broken.xlsx')
    replacement.request.resolve(failed)
    assert.equal(await replacement.promise, 'failed')
    const current = manager.getSnapshot().sources.availability
    assert.equal(current.status, 'ready')
    assert.equal(current.committed, committed)
    assert.equal(current.attempt.kind, 'failed')
    assert.equal(manager.getStore('availability', 'availability'), store)
    const cancelled = await begin('availability')
    assert.equal(manager.cancel('availability'), true)
    const next = await begin('overview')
    cancelled.request.resolve(success(cancelled.request.contract, cancelled.request.fileName, 5))
    assert.equal(await cancelled.promise, 'cancelled')
    assert.equal(manager.getSnapshot().sources.availability.committed, committed)
    next.request.resolve(success(next.request.contract, next.request.fileName, 3))
    assert.equal(await next.promise, 'committed')
  })

  it('rejects concurrent imports globally, including during file reading', async () => {
    const { manager, port } = setup()
    let resolveRead!: (buffer: ArrayBuffer) => void
    const pending = manager.importSource('overview', {
      ...file(), read: () => new Promise((resolve) => { resolveRead = resolve }),
    })
    await assert.rejects(manager.importSource('availability', file()), ImportBusyError)
    assert.equal(port.pending.length, 0)
    manager.cancel('overview')
    assert.equal(await pending, 'cancelled')
    resolveRead(new ArrayBuffer(4))
    await tick()
    assert.equal(port.pending.length, 0)
  })

  it('removes only the selected source and cancels an active replacement of that source', async () => {
    const { manager, complete, begin } = setup()
    await complete('overview')
    await complete('allocation')
    const allocation = manager.getStore('allocation', 'allocation')
    const replacement = await begin('overview')
    manager.remove('allocation')
    assert.equal(manager.getSnapshot().activeRole, 'overview')
    assert.equal(manager.getStore('allocation', 'allocation'), undefined)
    assert.ok(allocation)
    manager.remove('overview')
    assert.equal(await replacement.promise, 'superseded')
    assert.equal(replacement.request.signal.aborted, true)
    replacement.request.resolve(success(replacement.request.contract, replacement.request.fileName, 9))
    await tick()
    assert.equal(manager.getSnapshot().readyCount, 0)
    assert.equal(manager.getStore('overview', 'overview'), undefined)
    await complete('overview', 7)
    assert.equal(manager.getSnapshot().sources.overview.revision, 2)
  })

  it('reset invalidates late responses without clearing a new generation', async () => {
    const { manager, complete, begin } = setup()
    await complete('allocation')
    const previous = await begin('mapping')
    manager.reset()
    assert.equal(manager.getSnapshot().generation, 1)
    assert.equal(manager.getSnapshot().readyCount, 0)
    assert.equal(manager.getSnapshot().totalStoreBytes, 0)
    const next = await begin('mapping')
    previous.request.resolve(success(previous.request.contract, previous.request.fileName, 3))
    assert.equal(await previous.promise, 'superseded')
    assert.equal(manager.getSnapshot().activeRole, 'mapping')
    next.request.resolve(success(next.request.contract, next.request.fileName, 9))
    assert.equal(await next.promise, 'committed')
    assert.equal(manager.getSnapshot().readyCount, 1)
    assert.equal(manager.getStore('allocation', 'allocation'), undefined)
  })

  it('validates size and extension before reading and preserves a prior commit', async () => {
    const { manager, complete, port } = setup()
    await complete('allocation')
    const retained = manager.getStore('allocation', 'allocation')
    for (const [name, size, code] of [
      ['large.xlsx', DEFAULT_IMPORT_LIMITS.maxFileBytes + 1, 'FILE_TOO_LARGE'],
      ['text.txt', 4, 'UNSUPPORTED_EXTENSION'], ['empty.xlsx', 0, 'EMPTY_FILE'],
    ] as const) {
      const result = await manager.importSource('allocation', {
        name, size, read: () => { assert.fail('must not read invalid file') },
      })
      assert.equal(result, 'failed')
      const attempt = manager.getSnapshot().sources.allocation.attempt
      assert.equal(attempt.kind, 'failed')
      if (attempt.kind === 'failed') assert.equal(attempt.issues[0]?.code, code)
      assert.equal(manager.getStore('allocation', 'allocation'), retained)
    }
    assert.equal(port.pending.length, 1)
  })

  it('recovers from port error and rejects an incomplete success', async () => {
    const { manager, begin, complete } = setup()
    const first = await begin('mapping')
    first.request.reject(new Error('private cell text'))
    assert.equal(await first.promise, 'failed')
    const failure = manager.getSnapshot().sources.mapping.attempt
    assert.equal(failure.kind, 'failed')
    assert.ok(!JSON.stringify(failure).includes('private cell text'))
    const second = await begin('mapping')
    const result = success(second.request.contract, second.request.fileName, 1)
    if (!result.ok) assert.fail('synthetic result')
    second.request.resolve({ ...result, stores: new Map() })
    assert.equal(await second.promise, 'failed')
    assert.equal(manager.getSnapshot().sources.mapping.committed, null)
    await complete('mapping')
    assert.equal(manager.getSnapshot().readyCount, 1)
  })

  it('disposes the worker separately from resetting stored sources', async () => {
    const { manager, complete, begin, port } = setup()
    await complete('availability')
    const retained = manager.getStore('availability', 'availability')
    const active = await begin('mapping')
    manager.dispose()
    assert.equal(await active.promise, 'cancelled')
    assert.equal(port.disposed, 1)
    assert.equal(manager.getStore('availability', 'availability'), retained)
    assert.equal(manager.getSnapshot().readyCount, 1)
    await complete('overview')
    assert.equal(manager.getSnapshot().readyCount, 2)
  })
})
