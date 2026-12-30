import { describe, expect, it } from 'vitest'
import { createImportHandler } from '../../src/infrastructure/worker/importHandler.ts'
import type { EngineSelection } from '../../src/infrastructure/spreadsheet/readerRouting.ts'
import type { WorkerResponse } from '../../src/infrastructure/worker/protocol.ts'
import { minimalOoxml } from '../fixtures/ooxmlParts.ts'
import { buildWorkbook } from '../fixtures/workbookBuilder.ts'

const rows = [
  ['Date', 'Employee ID', 'Available Hours'],
  ...Array.from({ length: 3000 }, (_, i) => [45352 + (i % 28), `E${i % 9}`, 4 + (i % 5)]),
]

async function importOnce(
  bytes: Uint8Array,
  options: { name?: string; engine?: EngineSelection; cancel?: boolean } = {},
): Promise<WorkerResponse> {
  const responses: WorkerResponse[] = []
  const handler = createImportHandler((response) => responses.push(response))
  handler.handle({
    type: 'analyze',
    id: 1,
    profileId: 'availability',
    fileName: options.name ?? 'data.xlsx',
    buffer: bytes.slice().buffer,
    ...(options.engine === undefined ? {} : { engine: options.engine }),
  })
  if (options.cancel === true) handler.handle({ type: 'cancel', id: 1 })
  while (responses.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
  return responses[0] as WorkerResponse
}

const engineOf = (response: WorkerResponse): string | undefined => (response.type === 'result' ? response.engine : undefined)

describe('automatic reader routing', () => {
  it('routes OOXML packages to the stream reader, whatever the extension', async () => {
    const bytes = minimalOoxml({ rows })
    expect(engineOf(await importOnce(bytes))).toBe('ooxml-stream')
    const legacyName = await importOnce(bytes, { name: 'data.xls' })
    expect(legacyName).toMatchObject({ ok: true })
    expect(engineOf(legacyName)).toBe('ooxml-stream')
  })

  it('routes legacy BIFF workbooks to SheetJS', async () => {
    const bytes = buildWorkbook([{ name: 'Data', rows }], { bookType: 'biff8' })
    const response = await importOnce(bytes, { name: 'data.xls' })
    expect(response).toMatchObject({ ok: true })
    expect(engineOf(response)).toBe('sheetjs')
  })

  it('does not fall back to SheetJS after a corruption error', async () => {
    const bytes = minimalOoxml({ rows, overrides: { 'xl/worksheets/sheet1.xml': { crc: 1 } } })
    const response = await importOnce(bytes)
    expect(response).toMatchObject({ type: 'result', ok: false, engine: 'ooxml-stream' })
    if (response.type === 'result' && !response.ok) expect(response.issues[0]?.code).toBe('CORRUPT_FILE')
  })

  it('honours an explicit engine selection', async () => {
    const bytes = minimalOoxml({ rows })
    const response = await importOnce(bytes, { engine: 'sheetjs' })
    expect(response).toMatchObject({ ok: true })
    expect(engineOf(response)).toBe('sheetjs')
  })

  it('rejects unsupported content without selecting a SheetJS fallback', async () => {
    const response = await importOnce(new TextEncoder().encode('a,b,c\n1,2,3\n'), { name: 'data.xlsx' })
    expect(response).toMatchObject({ type: 'result', ok: false, engine: 'ooxml-stream' })
  })

  it.each<EngineSelection>(['auto', 'ooxml-stream', 'sheetjs'])('recovers after a cancelled import (%s)', async (engine) => {
    const bytes = minimalOoxml({ rows })
    expect((await importOnce(bytes, { engine, cancel: true })).type).toBe('cancelled')
    expect(await importOnce(bytes, { engine })).toMatchObject({ type: 'result', ok: true })
  })
})
