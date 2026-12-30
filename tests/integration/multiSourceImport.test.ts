import { describe, expect, it } from 'vitest'
import { ImportManager } from '../../src/application/sources/ImportManager.ts'
import { DEFAULT_SOURCE_CONTRACTS } from '../../src/application/sources/sourceContracts.ts'
import type { ImportFile } from '../../src/application/sources/SourceImportPort.ts'
import { SOURCE_ROLES, type SourceRole } from '../../src/domain/sources/sourceRole.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'
import { createImportHandler } from '../../src/infrastructure/worker/importHandler.ts'
import { WorkerImportClient, type WorkerLike } from '../../src/infrastructure/worker/WorkerImportClient.ts'
import { WorkerSourceImportPort } from '../../src/infrastructure/worker/WorkerSourceImportPort.ts'
import type { WorkerRequest } from '../../src/infrastructure/worker/protocol.ts'
import { buildWorkbook, type FixtureSheet } from '../fixtures/workbookBuilder.ts'

// Real handler, reader, contracts and adapter, with structured-clone transfer
// semantics. This is not a browser Worker or browser-memory benchmark.
class LoopbackWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  transferredBuffers = 0
  detachedBuffers = 0
  private terminated = false
  private readonly handler = createImportHandler((response, transfer = []) => {
    const buffers = transfer.filter((value): value is ArrayBuffer => value instanceof ArrayBuffer)
    this.transferredBuffers += buffers.length
    const received = structuredClone(response, { transfer: buffers })
    this.detachedBuffers += buffers.filter((buffer) => buffer.byteLength === 0).length
    queueMicrotask(() => {
      if (!this.terminated) this.onmessage?.({ data: received })
    })
  })

  postMessage(message: WorkerRequest, transfer: Transferable[] = []): void {
    const received = structuredClone(message, { transfer: transfer.filter((value): value is ArrayBuffer => value instanceof ArrayBuffer) })
    queueMicrotask(() => { if (!this.terminated) this.handler.handle(received) })
  }

  terminate(): void { this.terminated = true }
}

function workbook(role: SourceRole): ImportFile {
  const sheets: FixtureSheet[] = DEFAULT_SOURCE_CONTRACTS[role].tables.filter((table) => table.required).map((table) => ({
    name: table.worksheetAliases?.[0] ?? table.id,
    // Intentionally omit optional columns.
    rows: [
      table.columns.filter((column) => column.required).map((column) => column.aliases[0]!),
      table.columns.filter((column) => column.required).map((column) =>
        column.type === 'date' ? 45352 : column.type === 'number' ? 8 : column.type === 'ratio' ? 0.5 :
          column.field === 'profitCenterDescription' ? '00123 North' :
            column.field === 'employeeId' ? '000123' : 'Synthetic'),
    ],
  }))
  return asFile(role + '.xlsx', sheets)
}

function asFile(name: string, sheets: readonly FixtureSheet[]): ImportFile {
  const bytes = buildWorkbook(sheets)
  return { name, size: bytes.byteLength, read: () => Promise.resolve(bytes.slice().buffer) }
}

describe('multi-source import via real handlers', () => {
  it('retains four sources and all required tables through actual transferable buffers', async () => {
    const worker = new LoopbackWorker()
    const manager = new ImportManager(new WorkerSourceImportPort(new WorkerImportClient(() => worker)))
    for (const role of SOURCE_ROLES) expect(await manager.importSource(role, workbook(role))).toBe('committed')
    const snapshot = manager.getSnapshot()
    expect(snapshot.readyCount).toBe(4)
    expect(worker.transferredBuffers).toBeGreaterThan(0)
    expect(worker.detachedBuffers).toBe(worker.transferredBuffers)
    for (const role of SOURCE_ROLES) {
      const metadata = snapshot.sources[role].committed!
      for (const table of DEFAULT_SOURCE_CONTRACTS[role].tables.filter((entry) => entry.required)) {
        const store = manager.getStore(role, table.id)!
        expect(store.length).toBe(1)
        expect(store.sourceRowAt(0)).toBe(2)
        expect(storeChecksum(store, table.columns.map((col) => col.field))).toBe(
          metadata.summary.tables.find((item) => item.tableId === table.id)?.outputChecksum,
        )
        if (role !== 'mapping') expect(store.comparisonKeyAt('employeeId', 0)).toBe('123')
      }
    }
    expect(manager.getStore('allocation', 'allocation')?.columnIndex('projectType')).toBe(-1)
    expect(manager.getStore('mapping', 'confirmed-suggestions')).toBeUndefined()
    const before = snapshot.sources.mapping.committed
    const originalStore = manager.getStore('mapping', 'area-mapping')
    const beforeTransfers = worker.transferredBuffers
    const missingProject = asFile('incomplete.xlsx', [
      { name: 'area mapping', rows: [['Profit Center Description', 'Area'], ['123 North', 'North']] },
    ])
    expect(await manager.importSource('mapping', missingProject)).toBe('failed')
    expect(worker.transferredBuffers).toBe(beforeTransfers)
    expect(manager.getSnapshot().sources.mapping.committed).toBe(before)
    expect(manager.getStore('mapping', 'area-mapping')).toBe(originalStore)
    manager.dispose()
  })

  it('keeps the legacy summary-only result and rejects retention for a legacy profile', async () => {
    const worker = new LoopbackWorker()
    const client = new WorkerImportClient(() => worker)
    const input = workbook('availability')
    const legacy = await client.analyze({ profileId: 'availability', fileName: input.name,
      buffer: await input.read(new AbortController().signal) })
    expect(legacy.ok).toBe(true)
    if (legacy.ok) expect(legacy.retention).toBeUndefined()
    expect(worker.transferredBuffers).toBe(0)
    await expect(client.analyze({ profileId: 'availability', fileName: input.name,
      buffer: await input.read(new AbortController().signal), retainStores: true })).rejects.toThrow('workbook contract')
    client.dispose()
  })
})
