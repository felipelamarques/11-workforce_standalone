import { describe, expect, it } from 'vitest'
import { analyzeSource, type AnalysisResult } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { minimalOoxml, type MinimalOoxmlOptions } from '../fixtures/ooxmlParts.ts'
import { toInput } from '../fixtures/workbookBuilder.ts'

const profile = PROFILES['availability']!
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rows = [['Date', 'Employee ID', 'Available Hours'], [45352, 'E1', 4], [45353, 'E2', 5]]

const run = (options: Partial<MinimalOoxmlOptions>): Promise<AnalysisResult> =>
  analyzeSource(new OoxmlStreamReader(), toInput('data.xlsx', minimalOoxml({ rows, ...options })), profile, {
    limits: DEFAULT_IMPORT_LIMITS,
  })

const code = (result: AnalysisResult): string => (result.ok ? 'ok' : (result.issues[0]?.code ?? 'none'))
const inline = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
const numeric = (ref: string, value: number): string => `<c r="${ref}"><v>${value}</v></c>`
const header = `<row r="1">${inline('A1', 'Date')}${inline('B1', 'Employee ID')}${inline('C1', 'Available Hours')}</row>`
const body = `<row r="2">${numeric('A2', 45352)}${inline('B2', 'E1')}${numeric('C2', 4)}</row>`
const contentTypes = (workbookType: string, worksheetType: string): string =>
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  `<Override PartName="/xl/workbook.xml" ContentType="${workbookType}"/>` +
  `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${worksheetType}"/>` +
  '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'
const WORKBOOK_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
const WORKSHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'

describe('OoxmlStreamReader: namespace and package validation', () => {
  it('rejects well-formed XML that is not SpreadsheetML', async () => {
    const sheetXml = `<?xml version="1.0"?><worksheet xmlns="urn:example:other"><sheetData>${header}${body}</sheetData></worksheet>`
    expect(code(await run({ sheetXml }))).toBe('CORRUPT_FILE')
  })

  it('rejects an unexpected document element', async () => {
    const sheetXml = `<?xml version="1.0"?><chartsheet xmlns="${MAIN}"><sheetData>${header}</sheetData></chartsheet>`
    expect(code(await run({ sheetXml }))).toBe('CORRUPT_FILE')
  })

  it('accepts prefixed SpreadsheetML elements', async () => {
    const prefixed = (xml: string): string => xml.replace(/<(\/?)(row|c|is|t|v)\b/g, '<$1x:$2')
    const sheetXml = `<?xml version="1.0"?><x:worksheet xmlns:x="${MAIN}"><x:sheetData>${prefixed(header + body)}</x:sheetData></x:worksheet>`
    const result = await run({ sheetXml })
    expect(result.ok && result.summary.rowsAccepted).toBe(1)
  })

  it('skips subtrees in foreign namespaces instead of reading them as data', async () => {
    const foreign = `<mc:AlternateContent xmlns:mc="urn:example:compat"><row r="3">${inline('A3', 'Date')}</row></mc:AlternateContent>`
    const sheetXml = `<?xml version="1.0"?><worksheet xmlns="${MAIN}"><sheetData>${header}${body}${foreign}</sheetData></worksheet>`
    const result = await run({ sheetXml })
    expect(result.ok && result.summary.rowsRead).toBe(1)
  })

  it('rejects a workbook part whose content type is not SpreadsheetML', async () => {
    const data = contentTypes('application/vnd.example.other+xml', WORKSHEET_TYPE)
    expect(code(await run({ overrides: { '[Content_Types].xml': { data } } }))).toBe('UNSUPPORTED_FORMAT')
  })

  it('rejects a worksheet part with an unexpected content type', async () => {
    const data = contentTypes(WORKBOOK_TYPE, 'application/xml')
    expect(code(await run({ overrides: { '[Content_Types].xml': { data } } }))).toBe('CORRUPT_FILE')
  })

  it('rejects a sheet that uses an unknown relationship type', async () => {
    const data =
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://example.test/rel/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
    expect(code(await run({ overrides: { 'xl/_rels/workbook.xml.rels': { data } } }))).toBe('CORRUPT_FILE')
  })

  it('rejects relationships declared in a foreign namespace', async () => {
    const data =
      '<?xml version="1.0"?><Relationships xmlns="urn:example:other">' +
      '<Relationship Id="rId1" Type="x" Target="y"/></Relationships>'
    expect(code(await run({ overrides: { '_rels/.rels': { data } } }))).toBe('CORRUPT_FILE')
  })
})
