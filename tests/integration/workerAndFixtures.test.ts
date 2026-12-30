import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { ALLOCATION_PROFILE, MAPPING_WORKBOOK_CONTRACT } from '../../src/domain/spreadsheet/profiles.ts'
import { SheetJsReader } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { createImportHandler } from '../../src/infrastructure/worker/importHandler.ts'
import type { WorkerResponse } from '../../src/infrastructure/worker/protocol.ts'
import { ImportBusyError, ImportTimeoutError, WorkerImportClient, type WorkerLike } from '../../src/infrastructure/worker/WorkerImportClient.ts'
import { ImportCancelledError } from '../../src/application/import/analyzeSource.ts'
import { writeStreamingXlsx } from '../fixtures/streamingXlsx.ts'
import { buildWorkbook } from '../fixtures/workbookBuilder.ts'
import { expectedTotals, type SyntheticSpec } from '../fixtures/syntheticData.ts'

const spec: SyntheticSpec = {
  kind: 'allocation', rows: 3000, columns: 12, seed: 7, employees: 40, projects: 9, startSerial: 45352, days: 31,
}

const dir = await mkdtemp(join(tmpdir(), 'wf-fixture-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('streaming fixture writer and worker handler', () => {
  it('produces a workbook every reader configuration parses to the expected totals', async () => {
    const path = join(dir, 'stream.xlsx')
    await writeStreamingXlsx(path, spec, { extraSheets: ['Notes'] })
    const bytes = new Uint8Array(await readFile(path))
    const expected = expectedTotals(spec)

    for (const config of [
      { dense: false, selective: false, lean: false },
      { dense: true, selective: true, lean: true },
    ]) {
      const result = await analyzeSource(
        new SheetJsReader(config),
        { name: 'stream.xlsx', size: bytes.length, read: () => Promise.resolve(bytes.slice().buffer) },
        ALLOCATION_PROFILE,
        { limits: DEFAULT_IMPORT_LIMITS },
      )
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.summary.rowsAccepted).toBe(expected.rows)
      const col = result.store.columnIndex('scheduledHours')
      let hours = 0
      for (let i = 0; i < result.store.length; i++) hours += Number(result.store.valueAt(col, i))
      expect(hours).toBeCloseTo(expected.hours, 6)
      expect([...result.summary.months.keys()]).toEqual(['2024-03'])
    }
  })

  it('runs analysis through the handler and cancels cooperatively', async () => {
    const path = join(dir, 'handler.xlsx')
    await writeStreamingXlsx(path, { ...spec, rows: 20_000 })
    const bytes = new Uint8Array(await readFile(path))

    const responses: WorkerResponse[] = []
    const done = (): Promise<WorkerResponse> =>
      new Promise((resolve) => {
        const timer = setInterval(() => {
          const last = responses.at(-1)
          if (last !== undefined) {
            clearInterval(timer)
            resolve(last)
          }
        }, 5)
      })
    const handler = createImportHandler((r) => responses.push(r))
    handler.handle({ type: 'analyze', id: 1, profileId: 'allocation', fileName: 'x.xlsx', buffer: bytes.slice().buffer })
    const ok = await done()
    expect(ok).toMatchObject({ type: 'result', id: 1, ok: true })

    responses.length = 0
    handler.handle({ type: 'analyze', id: 2, profileId: 'allocation', fileName: 'x.xlsx', buffer: bytes.slice().buffer })
    handler.handle({ type: 'cancel', id: 2 })
    expect(await done()).toMatchObject({ type: 'cancelled', id: 2 })

    responses.length = 0
    handler.handle({ type: 'analyze', id: 3, profileId: 'nope', fileName: 'x.xlsx', buffer: new ArrayBuffer(1) })
    expect(await done()).toMatchObject({ type: 'failure', id: 3 })
  })

  it('rejects malformed workbook contracts in the Worker before opening the file', () => {
    const responses: WorkerResponse[] = []
    const handler = createImportHandler((response) => responses.push(response))
    handler.handle({
      type: 'analyze',
      id: 4,
      profileId: 'ignored',
      profile: {
        id: 'broken',
        version: '1',
        tables: [{ id: 'mapping', required: true, columns: [] }],
      },
      fileName: 'x.xlsx',
      buffer: new ArrayBuffer(1),
    })
    expect(responses[0]).toMatchObject({ type: 'failure', id: 4 })
    if (responses[0]?.type === 'failure') expect(responses[0].message).toContain('Invalid workbook contract configuration')
  })

  it('returns a complete multi-table contract result through the existing Worker protocol', async () => {
    const bytes = buildWorkbook([
      { name: 'Area Data', rows: [['Profit Center Description', 'Area'], ['00123 North', 'North']] },
      { name: 'Project Data', rows: [['Project Name', 'Internal Category'], ['Alpha', 'Generic']] },
    ])
    const responses: WorkerResponse[] = []
    const handler = createImportHandler((response) => responses.push(response))
    handler.handle({
      type: 'analyze',
      id: 5,
      profileId: 'ignored',
      profile: MAPPING_WORKBOOK_CONTRACT,
      fileName: 'mapping.xlsx',
      buffer: bytes.slice().buffer,
    })
    const completed = await new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setInterval(() => {
        const response = responses.find((item) => item.type === 'result' && item.id === 5)
        if (response !== undefined) {
          clearInterval(timer)
          clearTimeout(timeout)
          resolve(response)
        }
      }, 5)
      const timeout = setTimeout(() => {
        clearInterval(timer)
        reject(new Error('Worker did not return the contract result.'))
      }, 10_000)
    })
    expect(completed).toMatchObject({ type: 'result', id: 5, ok: true })
    if (completed.type === 'result' && completed.ok) {
      expect('kind' in completed.summary && completed.summary.kind).toBe('workbook-contract')
      expect('tables' in completed.summary && completed.summary.tables.map((table) => table.tableId))
        .toEqual(['area-mapping', 'project-mapping'])
      if ('tables' in completed.summary) {
        expect(completed.summary.tables[0]).toMatchObject({
          recordsRead: 1,
          recordsRetained: 1,
          recordsRejected: 0,
          recordsWithWarnings: 0,
          warningOccurrences: 0,
        })
      }
    }
  })
})

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  terminated = false
  postMessage(): void {
    // Never answers: simulates a long-running import.
  }
  terminate(): void {
    this.terminated = true
  }
}

describe('WorkerImportClient', () => {
  it('terminates the worker on abort and timeout and recreates it afterwards', async () => {
    const workers: FakeWorker[] = []
    const client = new WorkerImportClient(() => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    })
    const controller = new AbortController()
    const aborted = client.analyze({ profileId: 'p', fileName: 'f', buffer: new ArrayBuffer(1), signal: controller.signal })
    controller.abort()
    await expect(aborted).rejects.toBeInstanceOf(ImportCancelledError)
    expect(workers[0]?.terminated).toBe(true)

    await expect(
      client.analyze({ profileId: 'p', fileName: 'f', buffer: new ArrayBuffer(1), timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(ImportTimeoutError)
    expect(workers).toHaveLength(2)
    expect(workers[1]?.terminated).toBe(true)
  })
})

class ScriptedWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  terminated = false
  ids: number[] = []
  postMessage(message: { id?: number }): void {
    if (message.id !== undefined) this.ids.push(message.id)
  }
  terminate(): void {
    this.terminated = true
  }
  reply(response: WorkerResponse): void {
    this.onmessage?.({ data: response })
  }
}

describe('WorkerImportClient single active import', () => {
  const request = (extra: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    ({ profileId: 'p', fileName: 'f.xlsx', buffer: new ArrayBuffer(1), ...extra })
  const setup = () => {
    const workers: ScriptedWorker[] = []
    const client = new WorkerImportClient(() => {
      const worker = new ScriptedWorker()
      workers.push(worker)
      return worker
    })
    return { client, workers }
  }
  const okResult = (id: number): WorkerResponse => ({ type: 'result', id, ok: false, issues: [] })

  it('rejects a concurrent call with a typed error and lets the original import finish', async () => {
    const { client, workers } = setup()
    const first = client.analyze(request())
    await expect(client.analyze(request())).rejects.toBeInstanceOf(ImportBusyError)
    expect(workers).toHaveLength(1)
    expect(workers[0]?.terminated).toBe(false)
    workers[0]?.reply(okResult(workers[0].ids[0] ?? -1))
    await expect(first).resolves.toMatchObject({ type: 'result', ok: false })
  })

  it('accepts a new import after success and after a validation failure', async () => {
    const { client, workers } = setup()
    for (let round = 0; round < 2; round++) {
      const pending = client.analyze(request())
      workers[0]?.reply(okResult(workers[0].ids.at(-1) ?? -1))
      await expect(pending).resolves.toMatchObject({ type: 'result' })
    }
    expect(workers).toHaveLength(1)
  })

  it('accepts a new import after cancellation and ignores the stale response', async () => {
    const { client, workers } = setup()
    const controller = new AbortController()
    const cancelled = client.analyze(request({ signal: controller.signal }))
    controller.abort()
    await expect(cancelled).rejects.toBeInstanceOf(ImportCancelledError)

    const next = client.analyze(request())
    expect(workers).toHaveLength(2)
    workers[0]?.reply(okResult(1))
    workers[1]?.reply(okResult(workers[1].ids[0] ?? -1))
    await expect(next).resolves.toMatchObject({ type: 'result', id: 2 })
  })

  it('accepts a new import after a timeout', async () => {
    const { client, workers } = setup()
    await expect(client.analyze(request({ timeoutMs: 10 }))).rejects.toBeInstanceOf(ImportTimeoutError)
    const next = client.analyze(request())
    workers[1]?.reply(okResult(workers[1].ids[0] ?? -1))
    await expect(next).resolves.toMatchObject({ type: 'result' })
  })

  it('accepts a new import after a worker failure and after a crash', async () => {
    const { client, workers } = setup()
    const failed = client.analyze(request())
    workers[0]?.reply({ type: 'failure', id: workers[0].ids[0] ?? -1, message: 'boom' })
    await expect(failed).rejects.toThrow('boom')

    const crashed = client.analyze(request())
    workers[0]?.onerror?.({})
    await expect(crashed).rejects.toThrow('Worker crashed')

    const next = client.analyze(request())
    const worker = workers.at(-1)
    worker?.reply(okResult(worker.ids[0] ?? -1))
    await expect(next).resolves.toMatchObject({ type: 'result' })
  })

  it('accepts a new import after an initialization failure', async () => {
    let attempts = 0
    const worker = new ScriptedWorker()
    const client = new WorkerImportClient(() => {
      if (++attempts === 1) throw new Error('no worker')
      return worker
    })
    await expect(client.analyze(request())).rejects.toThrow('no worker')
    const next = client.analyze(request())
    worker.reply(okResult(worker.ids[0] ?? -1))
    await expect(next).resolves.toMatchObject({ type: 'result' })
  })

  it('rejects the active import when the client is disposed', async () => {
    const { client } = setup()
    const pending = client.analyze(request())
    client.dispose()
    await expect(pending).rejects.toBeInstanceOf(ImportCancelledError)
  })

  it('keeps independent clients independent', async () => {
    const a = setup()
    const b = setup()
    const first = a.client.analyze(request())
    const second = b.client.analyze(request())
    a.workers[0]?.reply(okResult(a.workers[0].ids[0] ?? -1))
    b.workers[0]?.reply(okResult(b.workers[0].ids[0] ?? -1))
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
  })
})
