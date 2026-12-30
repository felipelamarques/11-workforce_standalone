import { describe, expect, it } from 'vitest'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import { SheetJsReader, type SheetJsReaderConfig } from '../../src/infrastructure/spreadsheet/sheetJsReader.ts'
import { minimalOoxml, type MinimalOoxmlOptions } from '../fixtures/ooxmlParts.ts'
import { toInput } from '../fixtures/workbookBuilder.ts'

const header = ['Date', 'Employee ID', 'Available Hours']
const rows = [header, ...Array.from({ length: 50 }, (_, i) => [45352 + (i % 28), `E${i}`, 8])]

const configs: readonly [string, SheetJsReaderConfig][] = [
  ['default', { dense: true, selective: false, lean: false }],
  ['selective+lean', { dense: true, selective: true, lean: true }],
  ['strict (WTF)', { dense: true, selective: true, lean: true, strict: true }],
]

async function run(config: SheetJsReaderConfig, options: Partial<MinimalOoxmlOptions>) {
  const bytes = minimalOoxml({ rows, ...options })
  return analyzeSource(new SheetJsReader(config), toInput('data.xlsx', bytes), PROFILES['availability']!, {
    limits: DEFAULT_IMPORT_LIMITS,
  })
}

describe.each(configs)('partial parsing safeguards (%s)', (_label, config) => {
  it('imports a well-formed workbook completely', async () => {
    const result = await run(config, {})
    expect(result.ok && result.summary.rowsAccepted).toBe(50)
  })

  it('never succeeds when the worksheet XML is truncated', async () => {
    for (const cut of [250, 700, 1500]) expect((await run(config, { truncateSheetAt: cut })).ok).toBe(false)
  })

  it('never succeeds when the worksheet part is missing', async () => {
    const result = await run(config, { omitSheetPart: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(['READ_FAILED', 'CORRUPT_FILE']).toContain(result.issues[0]?.code)
  })

  it.each(['A1:C10', 'A1:C500', 'A1'])('does not lose rows when the declared dimension is %s', async (dimension) => {
    const result = await run(config, { declaredDimension: dimension })
    expect(result.ok && result.summary.rowsAccepted).toBe(50)
  })
})

describe('OOXML fixture variants', () => {
  it('reads inline strings, booleans and cached formula values', async () => {
    const data = [header, [45352, { formula: '"E"&"1"', cached: 'E1' }, { formula: '4+4', cached: 8 }]]
    const result = await run(configs[1]![1], { rows: data, inlineStrings: true })
    expect(result.ok && result.summary.rowsAccepted).toBe(1)
  })
})
