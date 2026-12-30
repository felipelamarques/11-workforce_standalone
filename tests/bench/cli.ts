// Benchmark driver (Node, not browser). Usage:
//   node tests/bench/cli.ts gen <scale>                    generate fixtures in the OS temp dir
//   node tests/bench/cli.ts all <scale> [dataset...]       isolated child per dataset x config
//   node tests/bench/cli.ts run <file> <profile> <config>  single measured run (child mode)
//   node tests/bench/cli.ts worker <file> <profile> <ms>   worker_thread run, optional terminate after <ms>
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getHeapStatistics } from 'node:v8'
import { Worker } from 'node:worker_threads'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import type { RecordStore } from '../../src/application/import/recordStore.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'
import type { SpreadsheetReader } from '../../src/application/ports/spreadsheetReader.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import type { SourceProfile } from '../../src/domain/spreadsheet/types.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { SheetJsReader, type SheetJsReaderConfig } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { readZipDirectory } from '../../src/infrastructure/spreadsheet/zipArchive.ts'
import type { WireSummary, WireWorkbookSummary, WorkerResponse } from '../../src/infrastructure/worker/protocol.ts'
import { writeStreamingXlsx } from '../fixtures/streamingXlsx.ts'
import { expectedTotals, type SyntheticSpec } from '../fixtures/syntheticData.ts'
import { SCENARIOS } from './scenarioFiles.ts'

const BENCH_DIR = join(tmpdir(), 'wf-bench')

const CONFIGS: Record<string, SheetJsReaderConfig> = {
  default: { dense: false, selective: false, lean: false },
  dense: { dense: true, selective: false, lean: false },
  selective: { dense: true, selective: true, lean: false },
  lean: { dense: true, selective: true, lean: true },
}
// Engines compared in Phase 1B; "ooxml" is the experimental streaming reader.
const ENGINES = ['dense', 'lean', 'ooxml']

function readerFor(name: string): SpreadsheetReader {
  if (name === 'ooxml') return new OoxmlStreamReader()
  const config = CONFIGS[name]
  if (config === undefined) throw new Error(`Unknown engine ${name}`)
  return new SheetJsReader(config)
}

function wireRowsAccepted(summary: WireSummary | WireWorkbookSummary): number {
  return 'rowsAccepted' in summary
    ? summary.rowsAccepted
    : summary.tables.reduce((total, table) => total + table.rowsAccepted, 0)
}

function wireChecksum(summary: WireSummary | WireWorkbookSummary): string {
  return 'outputChecksum' in summary
    ? summary.outputChecksum
    : summary.tables.map((table) => `${table.tableId}:${table.outputChecksum}`).join('|')
}

const checksumOf = (store: RecordStore, profile: SourceProfile): string =>
  storeChecksum(store, profile.columns.map((spec) => spec.field))

function expandedMb(bytes: Uint8Array): number | undefined {
  try {
    let total = 0
    for (const entry of readZipDirectory(bytes).values()) total += entry.uncompressedSize
    return mb(total)
  } catch {
    return undefined
  }
}

// Row and column counts are proportional to the volumes described for the real
// workload; all values are synthetic.
const BASE: Record<string, Omit<SyntheticSpec, 'seed'>> = {
  allocation: { kind: 'allocation', rows: 231_066, columns: 35, employees: 3000, projects: 900, startSerial: 45352, days: 31 },
  availability: { kind: 'availability', rows: 138_831, columns: 23, employees: 3000, projects: 1, startSerial: 45352, days: 31 },
  overview: { kind: 'allocation', rows: 4_763, columns: 30, employees: 3000, projects: 900, startSerial: 45352, days: 31 },
}

function specFor(dataset: string, scale: number): SyntheticSpec {
  const base = BASE[dataset]
  if (base === undefined) throw new Error(`Unknown dataset ${dataset}`)
  return { ...base, rows: base.rows * scale, seed: 42 }
}

const fileFor = (dataset: string, scale: number): string => {
  if (dataset in SCENARIOS || dataset === 'multisheet') return join(BENCH_DIR, `${dataset}-1x.xlsx`)
  // Damaged variants are derived in memory from the clean availability file.
  if (dataset.endsWith('-trunc') || dataset.endsWith('-flip')) return fileFor('availability', scale)
  return join(BENCH_DIR, `${dataset}-${scale}x.xlsx`)
}
const profileFor = (dataset: string): string => {
  const scenario = SCENARIOS[dataset]
  if (scenario !== undefined) return scenario.profile
  return dataset.startsWith('availability') || dataset === 'multisheet' ? 'availability' : 'allocation'
}
const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10
const heapMb = (): number => mb(getHeapStatistics().total_heap_size + process.memoryUsage().arrayBuffers)

// Truncation drops the end of the archive (and its central directory); the flip corrupts one
// byte in the middle of the compressed sheet data so that only the CRC can detect it.
function mutate(dataset: string, bytes: Uint8Array): Uint8Array {
  if (dataset.endsWith('-trunc')) return bytes.slice(0, Math.floor(bytes.length / 2))
  if (dataset.endsWith('-flip')) {
    const copy = bytes.slice()
    const middle = Math.floor(copy.length / 2)
    copy[middle] = (copy[middle] ?? 0) ^ 0xff
    return copy
  }
  return bytes
}

function startDriftMonitor(): { stop(): number } {
  let last = performance.now()
  let max = 0
  const timer = setInterval(() => {
    const now = performance.now()
    max = Math.max(max, now - last - 10)
    last = now
  }, 10)
  return { stop: () => (clearInterval(timer), max) }
}

async function runOne(file: string, profileId: string, configName: string, dataset: string, scale: number): Promise<void> {
  const profile = PROFILES[profileId]
  if (profile === undefined) throw new Error('Bad profile')
  const reader = readerFor(configName)
  const bytes = mutate(dataset, new Uint8Array(await readFile(file)))
  const baseRss = process.memoryUsage().rss
  const drift = startDriftMonitor()
  const started = performance.now()
  const result = await analyzeSource(
    reader,
    { name: file, size: bytes.length, read: () => Promise.resolve(bytes.buffer as ArrayBuffer) },
    profile,
    { limits: DEFAULT_IMPORT_LIMITS },
  )
  const wall = performance.now() - started
  const maxDriftMs = drift.stop()
  const peakRssMb = mb(process.resourceUsage().maxRSS * 1024)
  const postRunHeapMb = heapMb()

  const out: Record<string, unknown> = { dataset, scale, config: configName, fileMb: mb(bytes.length), expandedMb: expandedMb(bytes), baseRssMb: mb(baseRss), peakRssMb, postRunHeapMb, wallMs: Math.round(wall), maxDriftMs: Math.round(maxDriftMs) }
  if (result.ok) {
    const scenario = SCENARIOS[dataset]
    const hoursField = profileId === 'availability' ? 'availableHours' : 'scheduledHours'
    const col = result.store.columnIndex(hoursField)
    let hours = 0
    if (col >= 0) for (let i = 0; i < result.store.length; i++) hours += Number(result.store.valueAt(col, i))
    let accuracy: boolean
    if (scenario !== undefined) accuracy = 'rows' in scenario.expect && scenario.expect.rows === result.summary.rowsAccepted
    else {
      const expected = expectedTotals(specFor(dataset === 'multisheet' ? 'availability' : dataset, scale))
      accuracy = result.summary.rowsAccepted === expected.rows && Math.abs(hours - expected.hours) < 1e-6
    }
    Object.assign(out, {
      ok: true,
      parseMs: Math.round(result.summary.timings.parseMs),
      normalizeMs: Math.round(result.summary.timings.normalizeMs),
      totalMs: Math.round(result.summary.timings.totalMs),
      rowsAccepted: result.summary.rowsAccepted,
      rowsRejected: result.summary.rowsRejected,
      sheets: result.summary.sheetsInspected,
      accuracy,
      storeMb: mb(result.store.estimatedBytes()),
      checksum: checksumOf(result.store, profile),
      months: [...result.summary.months.keys()],
    })
    const gc = (globalThis as { gc?: () => void }).gc
    if (gc !== undefined) {
      gc()
      out['heapAfterGcMb'] = mb(process.memoryUsage().heapUsed)
    }
  } else {
    const scenario = SCENARIOS[dataset]
    const rejected = result.issues[0]?.code
    Object.assign(out, {
      ok: false,
      issues: result.issues.map((i) => i.code),
      // A rejection is the correct outcome for damaged or hostile inputs.
      accuracy: scenario !== undefined ? 'rejected' in scenario.expect && scenario.expect.rejected === rejected : dataset.endsWith('-trunc') || dataset.endsWith('-flip'),
    })
  }
  console.log(`RESULT ${JSON.stringify(out)}`)
}

async function runWorker(file: string, profileId: string, terminateAfterMs: number): Promise<void> {
  const bytes = new Uint8Array(await readFile(file))
  const worker = new Worker(new URL('./workerEntry.ts', import.meta.url))
  const drift = startDriftMonitor()
  const started = performance.now()
  const outcome = await new Promise<Record<string, unknown>>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    worker.on('message', (response: WorkerResponse) => {
      if (timer !== undefined) clearTimeout(timer)
      void worker.terminate()
      resolve({ terminated: false, response: response.type, ...(response.type === 'result' && response.ok ? { totalMs: Math.round(response.summary.timings.totalMs), rows: wireRowsAccepted(response.summary) } : {}) })
    })
    worker.on('error', (error: unknown) => resolve({ terminated: false, error: error instanceof Error ? error.message : String(error) }))
    if (terminateAfterMs > 0) {
      timer = setTimeout(() => {
        const t0 = performance.now()
        void worker.terminate().then(() => resolve({ terminated: true, terminateLatencyMs: Math.round(performance.now() - t0) }))
      }, terminateAfterMs)
    }
    const copy = bytes.slice().buffer
    worker.postMessage(
      {
        type: 'analyze', id: 1, profileId, fileName: file, buffer: copy, config: CONFIGS['lean'],
        engine: process.env['BENCH_ENGINE'] === 'ooxml' ? 'ooxml-stream' : 'sheetjs',
      },
      [copy],
    )
  })
  const wall = performance.now() - started
  console.log(`RESULT ${JSON.stringify({ mode: 'worker', file, wallMs: Math.round(wall), mainThreadMaxDriftMs: Math.round(drift.stop()), ...outcome })}`)
}

async function generate(scale: number, datasets: string[]): Promise<void> {
  await mkdir(BENCH_DIR, { recursive: true })
  for (const dataset of datasets) {
    const path = fileFor(dataset, scale)
    const base = dataset.replace(/-(trunc|flip)$/, '')
    if (base !== dataset) {
      // Damaged variants are derived from the clean base file at run time.
      if (!existsSync(path)) await generate(scale, [base])
      continue
    }
    const t0 = performance.now()
    const scenario = SCENARIOS[dataset]
    if (scenario !== undefined) await writeFile(path, scenario.build())
    else if (dataset === 'multisheet') {
      const extra = Array.from({ length: 19 }, (_, i) => `Notes ${i + 1}`)
      await writeStreamingXlsx(path, specFor('availability', 1), { extraSheets: extra })
    } else await writeStreamingXlsx(path, specFor(dataset, scale))
    console.log(`generated ${path} ${mb((await stat(path)).size)} MB in ${Math.round(performance.now() - t0)} ms`)
  }
}

function child(args: string[], timeoutMs: number): string {
  const run = spawnSync(process.execPath, ['--max-old-space-size=4096', '--expose-gc', fileURLToPath(import.meta.url), ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  })
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '))
  if (line !== undefined) return line.slice(7)
  const reason = run.error?.message ?? (run.stderr.split('\n').find((l) => /Error|heap|memory/i.test(l)) ?? `exit ${run.status}`)
  return JSON.stringify({ ok: false, failure: reason.slice(0, 200), signal: run.signal })
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

async function all(scale: number, datasets: string[]): Promise<void> {
  const repeat = Number(process.env['BENCH_REPEAT'] ?? 1)
  const engines = (process.env['BENCH_ENGINES'] ?? ENGINES.join(',')).split(',')
  const results: string[] = []
  for (const dataset of datasets) {
    const file = fileFor(dataset, scale)
    if (!existsSync(file)) await generate(scale, [dataset])
    for (const engine of engines) {
      const runs: Record<string, unknown>[] = []
      for (let i = 0; i < repeat; i++) {
        const line = child(['run', file, profileFor(dataset), engine, dataset, String(scale)], 300_000)
        console.log(line)
        results.push(line)
        runs.push(JSON.parse(line) as Record<string, unknown>)
      }
      const good = runs.filter((r) => r['ok'] === true)
      if (repeat > 1 && good.length > 0) {
        const pick = (key: string): number[] => good.map((r) => Number(r[key]))
        console.log(
          `SUMMARY ${JSON.stringify({
            dataset, scale, engine, runs: good.length, of: repeat,
            wallMedianMs: median(pick('wallMs')), wallMaxMs: Math.max(...pick('wallMs')),
            parseMedianMs: median(pick('parseMs')), normalizeMedianMs: median(pick('normalizeMs')),
            peakRssMedianMb: median(pick('peakRssMb')), peakRssMaxMb: Math.max(...pick('peakRssMb')),
            checksums: [...new Set(good.map((r) => r['checksum']))],
          })}`,
        )
      }
    }
  }
  await writeFile(join(BENCH_DIR, `results-${scale}x.json`), `[${results.join(',\n')}]\n`)
}

// Sequential multi-file import in one process: stores of every file are retained, as an
// application consolidating them would. Reports per-file and aggregate figures.
async function runSequence(engine: string, scale: number): Promise<void> {
  const files: [string, string][] = [
    ['allocation', 'allocation'],
    ['availability', 'availability'],
    ['overview', 'allocation'],
    ['depara', 'depara'],
  ]
  const kept: RecordStore[] = []
  const perFile: Record<string, unknown>[] = []
  const drift = startDriftMonitor()
  const started = performance.now()
  for (const [dataset, profileId] of files) {
    const profile = PROFILES[profileId]
    if (profile === undefined) throw new Error('Bad profile')
    const bytes = new Uint8Array(await readFile(fileFor(dataset, scale)))
    const t0 = performance.now()
    const result = await analyzeSource(
      readerFor(engine),
      { name: `${dataset}.xlsx`, size: bytes.length, read: () => Promise.resolve(bytes.buffer as ArrayBuffer) },
      profile,
      { limits: DEFAULT_IMPORT_LIMITS },
    )
    if (result.ok) kept.push(result.store)
    perFile.push({
      dataset,
      ok: result.ok,
      wallMs: Math.round(performance.now() - t0),
      rows: result.ok ? result.summary.rowsAccepted : 0,
      checksum: result.ok ? checksumOf(result.store, profile) : undefined,
    })
  }
  const wallMs = Math.round(performance.now() - started)
  console.log(
    `RESULT ${JSON.stringify({
      mode: 'sequence', config: engine, scale, wallMs, maxDriftMs: Math.round(drift.stop()),
      peakRssMb: mb(process.resourceUsage().maxRSS * 1024), retainedStoreMb: mb(kept.reduce((sum, s) => sum + s.estimatedBytes(), 0)),
      ok: perFile.every((f) => f['ok'] === true), perFile,
    })}`,
  )
}

// Cooperative cancel, forced termination and recovery inside real worker threads.
async function runCancellation(engine: string, scale: number): Promise<void> {
  const file = fileFor('availability', scale)
  const bytes = new Uint8Array(await readFile(file))
  const workerEngine = engine === 'ooxml' ? 'ooxml-stream' : 'sheetjs'
  const spawn = (): Worker => new Worker(new URL('./workerEntry.ts', import.meta.url))
  const post = (worker: Worker, id: number): void => {
    const copy = bytes.slice().buffer
    worker.postMessage(
      { type: 'analyze', id, profileId: 'availability', fileName: 'a.xlsx', buffer: copy, config: CONFIGS['lean'], engine: workerEngine },
      [copy],
    )
  }
  const firstResponse = (worker: Worker): Promise<WorkerResponse> =>
    new Promise((resolve) => worker.once('message', (response: WorkerResponse) => resolve(response)))
  const out: Record<string, unknown> = { mode: 'cancellation', config: engine, scale }

  // 1. Cooperative cancel 1 s into the import: how long until the worker acknowledges.
  let worker = spawn()
  post(worker, 1)
  const acknowledged = firstResponse(worker)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const requested = performance.now()
  worker.postMessage({ type: 'cancel', id: 1 })
  const response = await acknowledged
  out['cooperativeResponse'] = response.type
  out['cooperativeLatencyMs'] = Math.round(performance.now() - requested)
  await worker.terminate()

  // 2. Forced termination (what the client does on user cancel and timeout) and a fresh worker.
  worker = spawn()
  post(worker, 2)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const t0 = performance.now()
  await worker.terminate()
  out['terminateLatencyMs'] = Math.round(performance.now() - t0)

  // 3. Recovery: a new worker completes a full import.
  worker = spawn()
  const recovered = firstResponse(worker)
  const t1 = performance.now()
  post(worker, 3)
  const done = await recovered
  out['recoveryWallMs'] = Math.round(performance.now() - t1)
  out['recovered'] = done.type === 'result' && done.ok
  if (done.type === 'result' && done.ok) {
    out['recoveryRows'] = wireRowsAccepted(done.summary)
    out['recoveryChecksum'] = wireChecksum(done.summary)
  }
  await worker.terminate()
  console.log(`RESULT ${JSON.stringify(out)}`)
}

function repeated(args: string[], times: number, timeoutMs: number): void {
  for (let i = 0; i < times; i++) console.log(child(args, timeoutMs))
}

const [command, ...rest] = process.argv.slice(2)
const allDatasets = ['allocation', 'availability', 'overview']
if (command === 'gen') await generate(Number(rest[0] ?? 1), rest.slice(1).length > 0 ? rest.slice(1) : allDatasets)
else if (command === 'all') await all(Number(rest[0] ?? 1), rest.slice(1).length > 0 ? rest.slice(1) : allDatasets)
else if (command === 'run') await runOne(rest[0] ?? '', rest[1] ?? '', rest[2] ?? '', rest[3] ?? '', Number(rest[4] ?? 1))
else if (command === 'worker') await runWorker(rest[0] ?? '', rest[1] ?? '', Number(rest[2] ?? 0))
else if (command === 'sequence-child') await runSequence(rest[0] ?? 'ooxml', Number(rest[1] ?? 1))
else if (command === 'cancel-child') await runCancellation(rest[0] ?? 'ooxml', Number(rest[1] ?? 1))
else if (command === 'sequence' || command === 'cancel') {
  // node tests/bench/cli.ts sequence <scale>   (engines from BENCH_ENGINES, repeats from BENCH_REPEAT)
  const scale = Number(rest[0] ?? 1)
  const times = Number(process.env['BENCH_REPEAT'] ?? 1)
  for (const engine of (process.env['BENCH_ENGINES'] ?? ENGINES.join(',')).split(',')) {
    if (command === 'sequence') {
      for (const d of ['allocation', 'availability', 'overview']) if (!existsSync(fileFor(d, scale))) await generate(scale, [d])
      if (!existsSync(fileFor('depara', 1))) await generate(1, ['depara'])
    } else if (!existsSync(fileFor('availability', scale))) await generate(scale, ['availability'])
    repeated([`${command}-child`, engine, String(scale)], times, 900_000)
  }
} else console.error('unknown command')
