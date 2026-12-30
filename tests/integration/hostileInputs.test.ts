import { describe, expect, it } from 'vitest'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import type { IssueCode } from '../../src/domain/spreadsheet/types.ts'
import { SheetJsReader } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { buildWorkbook, toInput } from '../fixtures/workbookBuilder.ts'
import * as XLSX from 'xlsx'

const reader = new SheetJsReader()
const text = (value: string): Uint8Array => new TextEncoder().encode(value)

async function codeOf(name: string, bytes: Uint8Array, limits = DEFAULT_IMPORT_LIMITS): Promise<IssueCode | 'ok'> {
  const result = await reader.open(toInput(name, bytes), limits)
  if (result.ok) {
    result.workbook.close()
    return 'ok'
  }
  return result.issues[0]?.code ?? 'ok'
}

// Minimal ZIP with forged central-directory sizes, never decompressed by the inspector.
function forgedZip(entries: number, uncompressed: number, compressed: number, flags = 0): Uint8Array {
  const name = new TextEncoder().encode('a.xml')
  const central = new Uint8Array(46 + name.length)
  const cv = new DataView(central.buffer)
  cv.setUint32(0, 0x02014b50, true)
  cv.setUint16(8, flags, true)
  cv.setUint32(20, compressed, true)
  cv.setUint32(24, uncompressed, true)
  cv.setUint16(28, name.length, true)
  central.set(name, 46)
  const parts: Uint8Array[] = [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])]
  const offset = parts[0]?.length ?? 0
  let directory = new Uint8Array(0)
  for (let i = 0; i < entries; i++) directory = Uint8Array.from([...directory, ...central])
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries, true)
  ev.setUint16(10, entries, true)
  ev.setUint32(12, directory.length, true)
  ev.setUint32(16, offset, true)
  return Uint8Array.from([...(parts[0] ?? []), ...directory, ...end])
}

describe('hostile and malformed inputs', () => {
  const valid = buildWorkbook([{ name: 'Data', rows: [['a']] }])

  it('rejects empty files, unsupported extensions and disguised content', async () => {
    expect(await codeOf('a.xlsx', new Uint8Array(0))).toBe('EMPTY_FILE')
    expect(await codeOf('a.csv', text('a,b'))).toBe('UNSUPPORTED_EXTENSION')
    expect(await codeOf('a.xlsm', valid)).toBe('UNSUPPORTED_EXTENSION')
    expect(await codeOf('noext', valid)).toBe('UNSUPPORTED_EXTENSION')
    expect(await codeOf('a.xlsx', text('<html><body>hi</body></html>'))).toBe('UNSUPPORTED_FORMAT')
    expect(await codeOf('a.xls', text('a,b\n1,2'))).toBe('UNSUPPORTED_FORMAT')
    expect(await codeOf('a.xlsx', crypto.getRandomValues(new Uint8Array(512)))).toBe('UNSUPPORTED_FORMAT')
  })

  it('rejects truncated and corrupt containers', async () => {
    expect(await codeOf('a.xlsx', valid.slice(0, Math.floor(valid.length / 2)))).toBe('CORRUPT_FILE')
    const biff = buildWorkbook([{ name: 'Data', rows: [['a']] }], { bookType: 'biff8' })
    expect(await codeOf('a.xls', biff.slice(0, 600))).not.toBe('ok')
    expect(await codeOf('a.xlsx', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).toBe('CORRUPT_FILE')
  })

  it('detects password-protected OOXML containers', async () => {
    const cfb = XLSX.CFB.utils.cfb_new()
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptionInfo', new Uint8Array([4, 0, 4, 0]))
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptedPackage', new Uint8Array(16))
    const bytes = XLSX.CFB.write(cfb, { type: 'array' }) as ArrayBuffer
    expect(await codeOf('a.xlsx', new Uint8Array(bytes))).toBe('PASSWORD_PROTECTED')
  })

  it('enforces file size, archive entry count, size and ratio limits from the central directory', async () => {
    expect(await codeOf('a.xlsx', valid, { ...DEFAULT_IMPORT_LIMITS, maxFileBytes: 10 })).toBe('FILE_TOO_LARGE')
    expect(await codeOf('a.xlsx', forgedZip(1001, 10, 10))).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(await codeOf('a.xlsx', forgedZip(1, 4_000_000_000 - 1, 4_000_000_000 - 2))).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(await codeOf('a.xlsx', forgedZip(1, 500_000_000, 1_000))).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(await codeOf('a.xlsx', forgedZip(1, 10, 10, 1))).toBe('PASSWORD_PROTECTED')
    expect(await codeOf('a.xlsx', forgedZip(1, 0xffffffff, 10))).toBe('ZIP64_UNSUPPORTED')
  })

})
