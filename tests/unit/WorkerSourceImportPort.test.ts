import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { RecordStore } from '../../src/application/import/recordStore.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'
import { AVAILABILITY_CONTRACT } from '../../src/domain/spreadsheet/profiles.ts'
import { WorkerSourceImportPort } from '../../src/infrastructure/worker/WorkerSourceImportPort.ts'
import { ImportTimeoutError, WorkerImportClient, type WorkerLike } from '../../src/infrastructure/worker/WorkerImportClient.ts'
import type { WorkerRequest, WorkerResponse } from '../../src/infrastructure/worker/protocol.ts'

class ManualWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  onmessageerror: WorkerLike['onmessageerror'] = null
  request?: WorkerRequest
  terminated = false
  postMessage(request: WorkerRequest, transfer: Transferable[] = []): void {
    this.request = structuredClone(request, { transfer: transfer.filter((item): item is ArrayBuffer => item instanceof ArrayBuffer) })
  }
  terminate(): void { this.terminated = true }
  emit(response: WorkerResponse): void { this.onmessage?.({ data: response }) }
}

const contract = AVAILABILITY_CONTRACT
function result(id: number, includeRetention = true): WorkerResponse {
  const spec = contract.tables[0]!
  const store = new RecordStore(spec.columns, true, 8)
  store.append([1, '000123', 8], 2)
  const metadata = {
    tableId: spec.id, sheetName: 'Synthetic', headerRow: 1,
    rowsRead: 1, rowsAccepted: 1, rowsRejected: 0, rowsBlank: 0, recordsRead: 1, recordsRetained: 1,
    recordsRejected: 0, recordsWithWarnings: 0, warningOccurrences: 0, months: [], issues: [],
    storeBytes: store.estimatedBytes(), outputChecksum: storeChecksum(store, spec.columns.map((column) => column.field)),
  }
  const exported = store.exportTransfer()
  const adopted = structuredClone(exported.dto, { transfer: exported.buffers })
  return {
    type: 'result', id, ok: true,
    summary: { kind: 'workbook-contract', fileName: 'data.xlsx', format: 'xlsx',
      tables: [metadata], issues: [], timings: { parseMs: 1, normalizeMs: 1, totalMs: 2 } },
    ...(includeRetention ? { retention: { contractId: contract.id, contractVersion: contract.version,
      tables: [{ tableId: spec.id, store: adopted }] } } : {}),
  }
}

function setup(timeoutMs = 120_000) {
  const workers: ManualWorker[] = []
  const client = new WorkerImportClient(() => {
    const worker = new ManualWorker()
    workers.push(worker)
    return worker
  })
  const port = new WorkerSourceImportPort(client, timeoutMs)
  const start = () => {
    const buffer = new ArrayBuffer(8)
    const promise = port.importWorkbook('data.xlsx', buffer, contract, new AbortController().signal)
    assert.equal(buffer.byteLength, 0)
    const worker = workers.at(-1)!
    assert.equal(worker.request?.type, 'analyze')
    if (worker.request?.type === 'analyze') {
      assert.equal(worker.request.retainStores, true)
      assert.deepEqual(worker.request.profile, contract)
      assert.equal(worker.request.engine, 'auto')
    }
    return { promise, worker, id: worker.request!.id }
  }
  return { port, start }
}

describe('WorkerSourceImportPort', () => {
  it('requests the explicit contract and adopts the complete retained result', async () => {
    const { start, port } = setup()
    const active = start()
    active.worker.emit(result(active.id))
    const output = await active.promise
    assert.equal(output.ok, true)
    if (output.ok) {
      assert.equal(output.stores.get('availability')?.comparisonKeyAt('employeeId', 0), '123')
      assert.equal(output.stores.get('availability')?.sourceRowAt(0), 2)
    }
    port.dispose()
  })

  it('rejects success without retention and recovers on the next request', async () => {
    const { start, port } = setup()
    const first = start()
    first.worker.emit(result(first.id, false))
    await assert.rejects(first.promise, /retained workbook result/)
    const next = start()
    next.worker.emit(result(next.id))
    assert.equal((await next.promise).ok, true)
    port.dispose()
  })

  it('ignores captured stale handlers and recovers after message decoding errors', async () => {
    const { start, port } = setup()
    const first = start()
    const stale = first.worker.onmessage!
    first.worker.onmessageerror?.({})
    await assert.rejects(first.promise, /decoded/)
    assert.equal(first.worker.terminated, true)
    const next = start()
    stale({ data: result(first.id) })
    next.worker.emit(result(next.id))
    assert.equal((await next.promise).ok, true)
    port.dispose()
  })

  it('times out an unresponsive worker and recreates it', async () => {
    const { start, port } = setup(20)
    const first = start()
    await assert.rejects(first.promise, ImportTimeoutError)
    assert.equal(first.worker.terminated, true)
    const next = start()
    next.worker.emit(result(next.id))
    assert.equal((await next.promise).ok, true)
    port.dispose()
  })
})
