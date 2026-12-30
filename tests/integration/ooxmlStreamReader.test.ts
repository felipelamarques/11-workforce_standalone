import { describe, expect, it } from 'vitest'
import { analyzeSource, ImportCancelledError, type AnalysisResult } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS, type ImportLimits } from '../../src/domain/spreadsheet/limits.ts'
import { PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { SheetJsReader } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { minimalOoxml, type MinimalOoxmlOptions, type OoxmlCell } from '../fixtures/ooxmlParts.ts'
import { buildWorkbook, toInput } from '../fixtures/workbookBuilder.ts'

const header = ['Date', 'Employee ID', 'Available Hours']
const rows: (string | number)[][] = [header, ...Array.from({ length: 60 }, (_, i) => [45352 + (i % 28), `E${i % 7}`, 4 + (i % 5)])]
const profile = PROFILES['availability']!

async function run(
  bytes: Uint8Array,
  name = 'data.xlsx',
  limits: ImportLimits = DEFAULT_IMPORT_LIMITS,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  return analyzeSource(new OoxmlStreamReader(), toInput(name, bytes), profile, {
    limits,
    batchSize: 16,
    ...(signal === undefined ? {} : { signal }),
  })
}

const failure = (result: AnalysisResult): string => (result.ok ? 'ok' : (result.issues[0]?.code ?? 'none'))
const build = (options: Partial<MinimalOoxmlOptions> = {}): Uint8Array => minimalOoxml({ rows, ...options })

const SHEET_OPEN =
  '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
const SHEET_CLOSE = '</sheetData></worksheet>'
const inline = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
const headerXml = `<row r="1">${inline('A1', 'Date')}${inline('B1', 'Employee ID')}${inline('C1', 'Available Hours')}</row>`

describe('OoxmlStreamReader: correct imports', () => {
  it('matches the SheetJS reader on the same workbook', async () => {
    const streamed = await run(build())
    const sheetJs = await analyzeSource(new SheetJsReader(), toInput('data.xlsx', buildWorkbook([{ name: 'Data', rows }])), profile, {
      limits: DEFAULT_IMPORT_LIMITS,
    })
    expect(streamed.ok && sheetJs.ok).toBe(true)
    if (!streamed.ok || !sheetJs.ok) return
    expect(streamed.summary.rowsAccepted).toBe(60)
    expect(streamed.summary.rowsAccepted).toBe(sheetJs.summary.rowsAccepted)
    expect([...streamed.summary.months]).toEqual([...sheetJs.summary.months])
    expect(streamed.store.estimatedBytes()).toBe(sheetJs.store.estimatedBytes())
  })

  it('detects the format from content, not from the extension', async () => {
    const result = await run(build(), 'legacy-name.xls')
    expect(result.ok && result.summary.format).toBe('xls-ooxml')
  })

  it('supports inline strings, cached formula values and booleans', async () => {
    const data: OoxmlCell[][] = [header, [45352, { formula: '"E"&"1"', cached: 'E1' }, { formula: '4+4', cached: 8 }], [45353, 'E2', 3, true]]
    const result = await run(build({ rows: data, inlineStrings: true }))
    expect(result.ok && result.summary.rowsAccepted).toBe(2)
  })

  it('honours the 1904 date system', async () => {
    const result = await run(build({ date1904: true }))
    const baseline = await run(build())
    expect(result.ok && baseline.ok).toBe(true)
    if (result.ok && baseline.ok) expect([...result.summary.months]).not.toEqual([...baseline.summary.months])
  })

  it('does not trust the declared dimension', async () => {
    for (const declaredDimension of ['A1:C10', 'A1:C9999', 'A1']) {
      const result = await run(build({ declaredDimension }))
      expect(result.ok && result.summary.rowsAccepted).toBe(60)
    }
  })

  it('handles sparse row numbers and reports blank gaps', async () => {
    const xml = `${SHEET_OPEN}${headerXml}<row r="5"><c r="A5"><v>45352</v></c><c r="B5" t="inlineStr"><is><t>E1</t></is></c><c r="C5"><v>8</v></c></row>${SHEET_CLOSE}`
    const result = await run(build({ sheetXml: xml }))
    expect(result.ok && result.summary.rowsAccepted).toBe(1)
    expect(result.ok && result.summary.rowsBlank).toBe(3)
  })
})

describe('OoxmlStreamReader: rejections', () => {
  it.each([250, 700, 1500])('rejects worksheet XML truncated at %i characters', async (cut) => {
    expect(failure(await run(build({ truncateSheetAt: cut })))).toBe('CORRUPT_FILE')
  })

  it('rejects a missing worksheet part', async () => {
    expect(failure(await run(build({ omitSheetPart: true })))).toBe('CORRUPT_FILE')
  })

  it('rejects a wrong CRC-32 and a wrong declared size', async () => {
    expect(failure(await run(build({ overrides: { 'xl/worksheets/sheet1.xml': { crc: 123 } } })))).toBe('CORRUPT_FILE')
    expect(failure(await run(build({ overrides: { 'xl/worksheets/sheet1.xml': { declaredSize: 10 } } })))).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(failure(await run(build({ overrides: { 'xl/worksheets/sheet1.xml': { declaredSize: 50_000 } } })))).toBe('CORRUPT_FILE')
  })

  it('rejects a truncated archive', async () => {
    const bytes = build()
    expect(failure(await run(bytes.slice(0, bytes.length - 40)))).toBe('CORRUPT_FILE')
  })

  it('rejects DTD declarations', async () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY a "b">]><worksheet><sheetData>${headerXml}</sheetData></worksheet>`
    expect(failure(await run(build({ sheetXml: xml })))).toBe('CORRUPT_FILE')
  })

  it('rejects non UTF-8 XML', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-16"?><worksheet><sheetData>${headerXml}</sheetData></worksheet>`
    expect(failure(await run(build({ sheetXml: xml })))).toBe('UNSUPPORTED_FORMAT')
  })

  it('rejects invalid shared-string indexes', async () => {
    const xml = `${SHEET_OPEN}${headerXml}<row r="2"><c r="A2"><v>45352</v></c><c r="B2" t="s"><v>999</v></c><c r="C2"><v>1</v></c></row>${SHEET_CLOSE}`
    expect(failure(await run(build({ sheetXml: xml })))).toBe('CORRUPT_FILE')
  })

  it.each([
    ['rows out of order', `<row r="3"><c r="A3"><v>1</v></c></row><row r="2"><c r="A2"><v>1</v></c></row>`],
    ['duplicate cells', `<row r="2"><c r="A2"><v>1</v></c><c r="A2"><v>2</v></c></row>`],
    ['a cell outside its row', `<row r="2"><c r="A9"><v>1</v></c></row>`],
    ['an invalid number', `<row r="2"><c r="A2"><v>12abc</v></c></row>`],
    ['an unknown cell type', `<row r="2"><c r="A2" t="zz"><v>1</v></c></row>`],
  ])('rejects %s', async (_label, body) => {
    const result = await run(build({ sheetXml: `${SHEET_OPEN}${headerXml}${body}${SHEET_CLOSE}` }))
    expect(result.ok).toBe(false)
  })

  it('rejects unsafe entry paths and unsupported compression', async () => {
    expect(failure(await run(build({ extraParts: [{ name: '../evil.xml', data: '<a/>' }] })))).toBe('CORRUPT_FILE')
    expect(failure(await run(build({ overrides: { 'xl/sharedStrings.xml': { method: 9 } } })))).toBe('UNSUPPORTED_FORMAT')
  })

  it('rejects legacy BIFF and non-workbook content with deterministic codes', async () => {
    const biff = buildWorkbook([{ name: 'Data', rows: [['a']] }], { bookType: 'biff8' })
    expect(failure(await run(biff, 'data.xls'))).toBe('UNSUPPORTED_FORMAT')
    expect(failure(await run(new TextEncoder().encode('a,b\n1,2'), 'data.xlsx'))).toBe('UNSUPPORTED_FORMAT')
    expect(failure(await run(new Uint8Array(0)))).toBe('EMPTY_FILE')
  })

  it('enforces the actual decompressed byte limit', async () => {
    const limits = { ...DEFAULT_IMPORT_LIMITS, maxTotalUncompressedBytes: 600, maxEntryUncompressedBytes: 600 }
    const result = await run(build(), 'data.xlsx', limits)
    expect(failure(result)).toBe('ARCHIVE_LIMIT_EXCEEDED')
  })

  it('enforces the row limit', async () => {
    const limits = { ...DEFAULT_IMPORT_LIMITS, maxRows: 10 }
    expect(failure(await run(build(), 'data.xlsx', limits))).toBe('ROW_LIMIT_EXCEEDED')
  })

  it('stops promptly when cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(run(build(), 'data.xlsx', DEFAULT_IMPORT_LIMITS, controller.signal)).rejects.toBeInstanceOf(ImportCancelledError)
  })
})
