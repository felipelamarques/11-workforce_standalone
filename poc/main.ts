import { PROFILES } from '../src/domain/spreadsheet/profiles.ts'
import type { EngineSelection } from '../src/infrastructure/spreadsheet/readerRouting.ts'
import { WorkerImportClient, type WorkerLike } from '../src/infrastructure/worker/WorkerImportClient.ts'
import ImportWorker from '../src/infrastructure/worker/importWorker.ts?worker&inline'
import { buildWorkbook, type FixtureCell } from '../tests/fixtures/workbookBuilder.ts'
import { headerRow, syntheticCells, type SyntheticSpec } from '../tests/fixtures/syntheticData.ts'

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`Missing #${id}`)
  return element as T
}

const log = byId('log')
const driftOut = byId('drift')
const heapOut = byId('heap')
const activeProfile = byId('active-profile')
const profileSelect = byId<HTMLSelectElement>('profile')
const engineSelect = byId<HTMLSelectElement>('engine')
const customProfile = byId<HTMLTextAreaElement>('custom-profile')
const fileInput = byId<HTMLInputElement>('file')
const runButton = byId<HTMLButtonElement>('run')
const runAllButton = byId<HTMLButtonElement>('run-all')
const downloadButton = byId<HTMLButtonElement>('download')

const append = (line: string): void => {
  log.textContent = `${log.textContent ?? ''}${line}\n`
}

for (const id of Object.keys(PROFILES)) profileSelect.add(new Option(id, id))

// Main-thread responsiveness: largest delay of a 10 ms timer while an import runs.
let maxDrift = 0
let last = performance.now()
setInterval(() => {
  const now = performance.now()
  maxDrift = Math.max(maxDrift, now - last - 10)
  last = now
  driftOut.textContent = String(Math.round(maxDrift))
  const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory
  if (memory !== undefined) heapOut.textContent = String(Math.round(memory.usedJSHeapSize / 1048576))
}, 10)

const client = new WorkerImportClient(() => new ImportWorker() as unknown as WorkerLike)
let controller: AbortController | undefined

interface Selection {
  readonly profileId: string
  readonly profile?: unknown
  readonly label: string
}

// A custom profile exists only in this page's memory; it is never stored.
function selectedProfile(): Selection {
  const text = customProfile.value.trim()
  if (text === '') return { profileId: profileSelect.value, label: `built-in "${profileSelect.value}"` }
  return { profileId: 'custom', profile: JSON.parse(text) as unknown, label: 'custom (local, not persisted)' }
}

interface ImportRequest extends Selection {
  readonly name: string
  readonly buffer: ArrayBuffer
  readonly expectedRows?: number
  readonly timeoutMs?: number
  readonly generationMs?: number
  readonly engine?: EngineSelection
}

async function importBuffer(request: ImportRequest): Promise<unknown> {
  controller = new AbortController()
  maxDrift = 0
  activeProfile.textContent = request.label
  const requestedEngine = request.engine ?? (engineSelect.value as EngineSelection)
  const started = performance.now()
  const base = {
    profile: request.label,
    requestedEngine,
    file: request.name,
    ...(request.generationMs === undefined ? {} : { generationMs: Math.round(request.generationMs) }),
  }
  try {
    const result = await client.analyze({
      profileId: request.profileId,
      ...(request.profile === undefined ? {} : { profile: request.profile }),
      fileName: request.name,
      buffer: request.buffer,
      engine: requestedEngine,
      signal: controller.signal,
      timeoutMs: request.timeoutMs ?? 120_000,
    })
    const detail = result.ok ? result.summary : { issues: result.issues.map((i) => `${i.code}: ${i.message}`) }
    const acceptedRows = result.ok && 'rowsAccepted' in result.summary ? result.summary.rowsAccepted : undefined
    const outcome = {
      ok: result.ok,
      ...base,
      engine: result.engine ?? 'n/a',
      wallMs: Math.round(performance.now() - started),
      maxDriftMs: Math.round(maxDrift),
      ...(request.expectedRows === undefined
        ? {}
        : {
            expectedRows: request.expectedRows,
            rowCountMatches: acceptedRows === request.expectedRows,
          }),
      ...detail,
    }
    append(JSON.stringify(outcome))
    return outcome
  } catch (error) {
    const outcome = {
      ok: false,
      ...base,
      error: error instanceof Error ? error.name : 'unknown',
      wallMs: Math.round(performance.now() - started),
      maxDriftMs: Math.round(maxDrift),
    }
    append(JSON.stringify(outcome))
    return outcome
  }
}

type BuiltInProfileId = 'availability' | 'allocation' | 'overview' | 'depara'

function generate(profileId: BuiltInProfileId, rows: number, columns: number): Uint8Array {
  if (profileId === 'allocation' || profileId === 'availability') {
    const spec: SyntheticSpec = {
      kind: profileId, rows, columns, seed: 1, employees: 500, projects: 50, startSerial: 45352, days: 31,
    }
    const data: FixtureCell[][] = [headerRow(spec)]
    for (let i = 0; i < rows; i++) data.push(syntheticCells(spec, i))
    return buildWorkbook([{ name: 'Data', rows: data }])
  }

  const headers: Record<'overview' | 'depara', string[]> = {
    overview: ['Employee ID', 'Organization Unit', 'Role', 'Status'],
    depara: ['Source Code', 'Target Code', 'Description'],
  }
  const baseHeaders = headers[profileId]
  const width = Math.max(columns, baseHeaders.length)
  const data: FixtureCell[][] = [
    [...baseHeaders, ...Array.from({ length: width - baseHeaders.length }, (_, i) => `Extra ${i + 1}`)],
  ]
  for (let i = 0; i < rows; i++) {
    const values =
      profileId === 'overview'
        ? [`E${String(i % 500).padStart(6, '0')}`, `Unit ${i % 20}`, `Role ${i % 12}`, i % 2 === 0 ? 'Active' : 'Inactive']
        : [`SRC${String(i).padStart(6, '0')}`, `DST${String(i % 1000).padStart(6, '0')}`, `Description ${i % 50}`]
    data.push([
      ...values,
      ...Array.from({ length: width - values.length }, (_, column) => `Note ${(i + column) % 50}`),
    ])
  }
  return buildWorkbook([{ name: 'Data', rows: data }])
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  if (file === undefined) return
  let selection: Selection
  try {
    selection = selectedProfile()
  } catch {
    append('Custom profile is not valid JSON.')
    fileInput.value = ''
    return
  }
  // Clearing the value lets the same file be selected again and trigger a new import.
  void file.arrayBuffer().then((buffer) => {
    fileInput.value = ''
    return importBuffer({ name: file.name, buffer, ...selection })
  }).catch((error: unknown) => {
    fileInput.value = ''
    append(JSON.stringify({
      ok: false,
      file: file.name,
      error: error instanceof Error ? error.name : 'FileReadError',
      message: 'The selected file could not be read.',
    }))
  })
})
byId('cancel').addEventListener('click', () => controller?.abort())

// Generation runs on the main thread; it is timed apart so it never counts as import drift.
function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${label} must be a positive integer.`)
  return value
}

function runSynthetic(
  rows: number,
  cols: number,
  profileId: BuiltInProfileId = profileSelect.value as BuiltInProfileId,
  timeoutMs?: number,
): Promise<unknown> {
  if (customProfile.value.trim() !== '') throw new Error('Clear custom profile JSON before generating a built-in profile.')
  const expectedRows = positiveInteger(rows, 'Rows')
  const columns = positiveInteger(cols, 'Columns')
  const t0 = performance.now()
  const bytes = generate(profileId, expectedRows, columns)
  const generationMs = performance.now() - t0
  lastSynthetic = { profileId, bytes }
  downloadButton.disabled = false
  return importBuffer({
    name: `synthetic-${profileId}.xlsx`,
    buffer: bytes.buffer as ArrayBuffer,
    profileId,
    label: `built-in "${profileId}"`,
    expectedRows,
    generationMs,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

let lastSynthetic: { readonly profileId: BuiltInProfileId; readonly bytes: Uint8Array } | undefined

function reportHarnessError(error: unknown): void {
  append(JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.name : 'HarnessError',
    message: error instanceof Error ? error.message : 'The PoC test could not be started.',
  }))
}

runButton.addEventListener('click', () => {
  void runSynthetic(
    Number(byId<HTMLInputElement>('rows').value),
    Number(byId<HTMLInputElement>('cols').value),
  ).catch(reportHarnessError)
})

runAllButton.addEventListener('click', () => {
  const controls = [runButton, fileInput, profileSelect, engineSelect, runAllButton, downloadButton]
  for (const control of controls) control.disabled = true
  void (async () => {
    try {
      const rows = Number(byId<HTMLInputElement>('rows').value)
      const columns = Number(byId<HTMLInputElement>('cols').value)
      for (const profileId of Object.keys(PROFILES) as BuiltInProfileId[]) {
        profileSelect.value = profileId
        await runSynthetic(rows, columns, profileId)
      }
    } catch (error) {
      reportHarnessError(error)
    } finally {
      for (const control of controls) control.disabled = false
    }
  })()
})

downloadButton.addEventListener('click', () => {
  if (lastSynthetic === undefined) return
  const buffer = new ArrayBuffer(lastSynthetic.bytes.byteLength)
  new Uint8Array(buffer).set(lastSynthetic.bytes)
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `synthetic-${lastSynthetic.profileId}.xlsx`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
})

// Automation hooks for browser-driven verification.
const hooks = window as unknown as Record<string, unknown>
hooks['__pocRun'] = runSynthetic
hooks['__pocAbortAfter'] = (rows: number, cols: number, ms: number) => {
  const pending = runSynthetic(rows, cols)
  setTimeout(() => controller?.abort(), ms)
  return pending
}
