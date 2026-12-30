// Generates the synthetic fixtures used for manual browser homologation and a manifest with
// the expected record counts and checksums. Usage:
//   node --max-old-space-size=6144 tests/bench/homologationFixtures.ts [outputDir]
// The output directory must not exist yet or must be empty and outside the repository; nothing is
// ever deleted. Without an argument a new directory is created under the OS temp directory.
// Every expected checksum is produced by two independent readers (SheetJS and OOXML stream);
// the manifest is written only when both agree. All data is synthetic.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'
import type { SpreadsheetReader } from '../../src/application/ports/spreadsheetReader.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import { RoutingSpreadsheetReader } from '../../src/infrastructure/spreadsheet/readerRouting.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { SheetJsReader } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { minimalOoxml } from '../fixtures/ooxmlParts.ts'
import { writeStreamingXlsx } from '../fixtures/streamingXlsx.ts'
import type { SyntheticSpec } from '../fixtures/syntheticData.ts'
import { prepareOutputDirectory } from './outputDirectory.ts'

const outDir = await prepareOutputDirectory(process.argv[2], {
  repositoryRoot: fileURLToPath(new URL('../../', import.meta.url)),
})
console.log(`output directory: ${outDir}`)

const AVAILABILITY: Omit<SyntheticSpec, 'seed' | 'rows'> = { kind: 'availability', columns: 23, employees: 3000, projects: 1, startSerial: 45352, days: 31 }
const ALLOCATION: Omit<SyntheticSpec, 'seed' | 'rows'> = { kind: 'allocation', columns: 35, employees: 3000, projects: 900, startSerial: 45352, days: 31 }

// One row per employee; ids are unique so the row count equals the record count.
function overviewRows(count: number): (string | number)[][] {
  const rows: (string | number)[][] = [['Employee ID', 'Organization Unit', 'Role', 'Status']]
  for (let i = 0; i < count; i++) {
    rows.push([`E${String(i).padStart(6, '0')}`, `Unit ${i % 20}`, `Role ${i % 12}`, i % 2 === 0 ? 'Active' : 'Inactive'])
  }
  return rows
}

function deparaRows(count: number): (string | number)[][] {
  const rows: (string | number)[][] = [['Source Code', 'Target Code', 'Description']]
  for (let i = 0; i < count; i++) rows.push([`SRC-${i}`, `TGT-${(i * 7) % 20_000}`, `Mapping ${i} synthetic`])
  return rows
}

interface ValidFixture {
  readonly file: string
  readonly profile: string
  readonly rows: number
}

const VALID: ValidFixture[] = [
  { file: 'valid-availability-1x.xlsx', profile: 'availability', rows: 138_831 },
  { file: 'valid-availability-2x.xlsx', profile: 'availability', rows: 277_662 },
  { file: 'valid-allocation-1x.xlsx', profile: 'allocation', rows: 231_066 },
  { file: 'valid-allocation-2x.xlsx', profile: 'allocation', rows: 462_132 },
  { file: 'valid-overview-1x.xlsx', profile: 'overview', rows: 4_763 },
  { file: 'valid-overview-2x.xlsx', profile: 'overview', rows: 9_526 },
  { file: 'valid-depara-1x.xlsx', profile: 'depara', rows: 150_000 },
  { file: 'valid-depara-2x.xlsx', profile: 'depara', rows: 300_000 },
]

// Rewrites the CRC-32 stored in the central directory of every worksheet entry. The compressed
// data stays intact, so inflation and the size check succeed and only the CRC check can fail.
function corruptSheetCrc(bytes: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(bytes)
  const view = new DataView(copy.buffer)
  let patched = 0
  for (let i = 0; i + 46 <= copy.length; i++) {
    if (view.getUint32(i, true) !== 0x02014b50) continue
    const nameLength = view.getUint16(i + 28, true)
    const name = new TextDecoder().decode(copy.subarray(i + 46, i + 46 + nameLength))
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue
    view.setUint32(i + 16, (view.getUint32(i + 16, true) ^ 0xdeadbeef) >>> 0, true)
    patched++
  }
  if (patched === 0) throw new Error('No worksheet entry found in the central directory.')
  return copy
}

async function importWith(reader: SpreadsheetReader, name: string, bytes: Uint8Array, profileId: string) {
  const profile = PROFILES[profileId]
  if (profile === undefined) throw new Error(`Unknown profile ${profileId}`)
  const result = await analyzeSource(
    reader,
    { name, size: bytes.length, read: () => Promise.resolve(Uint8Array.from(bytes).buffer as ArrayBuffer) },
    profile,
    { limits: DEFAULT_IMPORT_LIMITS },
  )
  if (!result.ok) return { ok: false as const, issues: result.issues.map((issue) => `${issue.code}: ${issue.message}`) }
  return {
    ok: true as const,
    rows: result.summary.rowsAccepted,
    rejected: result.summary.rowsRejected,
    checksum: storeChecksum(result.store, profile.columns.map((spec) => spec.field)),
  }
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const path = (file: string): string => join(outDir, file)

await writeStreamingXlsx(path('valid-availability-1x.xlsx'), { ...AVAILABILITY, rows: 138_831, seed: 42 })
await writeStreamingXlsx(path('valid-availability-2x.xlsx'), { ...AVAILABILITY, rows: 277_662, seed: 42 })
await writeStreamingXlsx(path('valid-allocation-1x.xlsx'), { ...ALLOCATION, rows: 231_066, seed: 42 })
await writeStreamingXlsx(path('valid-allocation-2x.xlsx'), { ...ALLOCATION, rows: 462_132, seed: 42 })
await writeFile(path('valid-overview-1x.xlsx'), minimalOoxml({ rows: overviewRows(4_763) }))
await writeFile(path('valid-overview-2x.xlsx'), minimalOoxml({ rows: overviewRows(9_526) }))
await writeFile(path('valid-depara-1x.xlsx'), minimalOoxml({ rows: deparaRows(150_000) }))
await writeFile(path('valid-depara-2x.xlsx'), minimalOoxml({ rows: deparaRows(300_000) }))

const manifest: Record<string, unknown>[] = []
for (const fixture of VALID) {
  const bytes = new Uint8Array(await readFile(path(fixture.file)))
  const ooxml = await importWith(new OoxmlStreamReader(), fixture.file, bytes, fixture.profile)
  const sheetJs = await importWith(new SheetJsReader(), fixture.file, bytes, fixture.profile)
  const agree = ooxml.ok && sheetJs.ok && ooxml.checksum === sheetJs.checksum && ooxml.rows === fixture.rows && sheetJs.rows === fixture.rows
  console.log(fixture.file, JSON.stringify({ ooxml, sheetJs, agree }))
  if (!agree || !ooxml.ok) throw new Error(`Engines disagree or row count is wrong for ${fixture.file}`)
  manifest.push({ file: fixture.file, profile: fixture.profile, bytes: bytes.length, sha256: sha256(bytes), rowsExpected: fixture.rows, rowsRejected: ooxml.rejected, checksum: ooxml.checksum, verifiedBy: ['ooxml-stream', 'sheetjs'] })
}

// Valid OOXML package behind the other supported extension: the content signature decides.
const availability = new Uint8Array(await readFile(path('valid-availability-1x.xlsx')))
await writeFile(path('valid-availability-1x-as-xls.xls'), availability)
// A valid OOXML package behind an unsupported extension; the reader gates on extension first.
await writeFile(path('valid-availability-1x-as.txt'), availability)

const smallAvailability = minimalOoxml({ rows: [['Date', 'Employee ID', 'Available Hours'], [45352, 'E000001', 8], [45353, 'E000002', 6]] })
const invalid: { file: string; bytes: Uint8Array; description: string }[] = [
  { file: 'invalid-crc.xlsx', bytes: corruptSheetCrc(availability), description: 'central-directory CRC-32 of the worksheet altered; data intact' },
  { file: 'invalid-crc-small.xlsx', bytes: corruptSheetCrc(smallAvailability), description: 'same corruption on a 2-row workbook' },
  { file: 'invalid-truncated.xlsx', bytes: availability.slice(0, Math.floor(availability.length / 2)), description: 'archive cut in half (no central directory)' },
  { file: 'invalid-empty.xlsx', bytes: new Uint8Array(0), description: 'zero bytes' },
  { file: 'invalid-text-renamed.xlsx', bytes: new TextEncoder().encode('this is plain text, not a spreadsheet\n'), description: 'plain text named .xlsx' },
]
for (const item of invalid) {
  await writeFile(path(item.file), item.bytes)
  const direct = await importWith(new OoxmlStreamReader(), item.file, item.bytes, 'availability')
  const routed = await importWith(new RoutingSpreadsheetReader('auto'), item.file, item.bytes, 'availability')
  console.log(item.file, JSON.stringify({ direct, routed }))
  manifest.push({ file: item.file, profile: 'availability', bytes: item.bytes.length, sha256: sha256(item.bytes), description: item.description, expected: direct })
}
for (const file of ['valid-availability-1x-as-xls.xls', 'valid-availability-1x-as.txt']) {
  const bytes = new Uint8Array(await readFile(path(file)))
  const direct = await importWith(new OoxmlStreamReader(), file, bytes, 'availability')
  const routed = await importWith(new RoutingSpreadsheetReader('auto'), file, bytes, 'availability')
  console.log(file, JSON.stringify({ direct, routed }))
  manifest.push({ file, profile: 'availability', bytes: bytes.length, sha256: sha256(bytes), expected: direct })
}

await writeFile(path('manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`manifest written to ${path('manifest.json')}`)
