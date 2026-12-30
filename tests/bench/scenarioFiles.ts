import { minimalOoxml } from '../fixtures/ooxmlParts.ts'

// Synthetic scenario workbooks for the benchmark (in memory; written to the OS temp dir by the CLI).
// Every value is generated; nothing here mirrors a real schema.

export interface Scenario {
  readonly profile: string
  readonly build: () => Uint8Array
  // Expected outcome so the benchmark can flag wrong results: accepted rows, or a rejection code.
  readonly expect: { readonly rows: number } | { readonly rejected: string }
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const sheetHead = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${MAIN}"><sheetData>`
const inline = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
const headerXml = `<row r="1">${inline('A1', 'Date')}${inline('B1', 'Employee ID')}${inline('C1', 'Available Hours')}</row>`

function depara(): Uint8Array {
  const rows: (string | number)[][] = [['Source Code', 'Target Code', 'Description']]
  for (let i = 0; i < 150_000; i++) rows.push([`SRC-${i}`, `TGT-${(i * 7) % 20_000}`, `Mapping ${i} synthetic`])
  return minimalOoxml({ rows })
}

// One unique shared string per row: stresses the (non-streamable) shared-string table.
function largeSharedStrings(): Uint8Array {
  const rows: (string | number)[][] = [['Date', 'Employee ID', 'Available Hours']]
  for (let i = 0; i < 500_000; i++) rows.push([45352 + (i % 28), `EMP-${i}`, 4 + (i % 5)])
  return minimalOoxml({ rows })
}

// Rows separated by whitespace padding: compresses extremely well, like a decompression bomb.
function padded(rowCount: number, padding: number): Uint8Array {
  const pad = ' '.repeat(padding)
  const parts: string[] = [sheetHead, headerXml]
  for (let i = 0; i < rowCount; i++) {
    const r = i + 2
    parts.push(`<row r="${r}"><c r="A${r}"><v>${45352 + (i % 28)}</v></c>${inline(`B${r}`, `E${i % 9}`)}<c r="C${r}"><v>4</v></c></row>${pad}`)
  }
  parts.push('</sheetData></worksheet>')
  return minimalOoxml({ rows: [['x']], sheetXml: parts.join('') })
}

// The central directory claims 1 KiB while the entry really inflates to ~200 MB.
function lyingHeaderBomb(): Uint8Array {
  const filler = ' '.repeat(1 << 20)
  const parts: string[] = [sheetHead, headerXml]
  for (let i = 0; i < 200; i++) parts.push(filler)
  parts.push('</sheetData></worksheet>')
  return minimalOoxml({ rows: [['x']], sheetXml: parts.join(''), overrides: { 'xl/worksheets/sheet1.xml': { declaredSize: 1024 } } })
}

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  depara: { profile: 'depara', build: depara, expect: { rows: 150_000 } },
  'shared-strings': { profile: 'availability', build: largeSharedStrings, expect: { rows: 500_000 } },
  'compressed-moderate': { profile: 'availability', build: () => padded(200_000, 150), expect: { rows: 200_000 } },
  'compressed-high': { profile: 'availability', build: () => padded(20_000, 8_000), expect: { rejected: 'ARCHIVE_LIMIT_EXCEEDED' } },
  'lying-header-bomb': { profile: 'availability', build: lyingHeaderBomb, expect: { rejected: 'ARCHIVE_LIMIT_EXCEEDED' } },
}
