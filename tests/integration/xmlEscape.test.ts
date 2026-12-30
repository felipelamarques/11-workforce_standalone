import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { analyzeSource } from '../../src/application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import { ALLOCATION_PROFILE, PROFILES } from '../../src/domain/spreadsheet/profiles.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { minimalOoxml } from '../fixtures/ooxmlParts.ts'
import { writeStreamingXlsx } from '../fixtures/streamingXlsx.ts'
import type { SyntheticSpec } from '../fixtures/syntheticData.ts'
import { escapeXml } from '../fixtures/xmlEscape.ts'
import { toInput } from '../fixtures/workbookBuilder.ts'

const dir = await mkdtemp(join(tmpdir(), 'wf-xmlescape-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

const spec: SyntheticSpec = {
  kind: 'allocation', rows: 50, columns: 12, seed: 3, employees: 5, projects: 3, startSerial: 45352, days: 28,
}

describe('escapeXml', () => {
  it.each([
    ['a & b', 'a &amp; b'],
    ['1 < 2 > 0', '1 &lt; 2 &gt; 0'],
    ['say "hi"', 'say &quot;hi&quot;'],
    ["it's", 'it&apos;s'],
    ['R&D <"Q1"> \'x\'', 'R&amp;D &lt;&quot;Q1&quot;&gt; &apos;x&apos;'],
    ['Ação — São Paulo ✓', 'Ação — São Paulo ✓'],
    ['&amp;', '&amp;amp;'],
  ])('escapes %j', (input, expected) => {
    expect(escapeXml(input)).toBe(expected)
  })

  it('produces a well-formed attribute value in both quote styles', () => {
    const escaped = escapeXml('a"b\'c&d<e>')
    expect(escaped).not.toMatch(/["'<>]/)
    expect(escaped.replace(/&(amp|lt|gt|quot|apos);/g, '')).not.toContain('&')
  })
})

describe('fixture generators serialize special characters', () => {
  const names = ['R&D "Q1" <x>', "Equipe d'Ação", 'Plan & Alloc > 5']

  it.each(names)('minimalOoxml keeps sheet name %j through a round trip', async (sheetName) => {
    const rows = [['Date', 'Employee ID', 'Available Hours'], [45352, 'E1', 8]]
    const result = await analyzeSource(
      new OoxmlStreamReader(),
      toInput('data.xlsx', minimalOoxml({ rows, sheetName })),
      PROFILES['availability']!,
      { limits: DEFAULT_IMPORT_LIMITS },
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.summary.sheetName).toBe(sheetName)
  })

  it.each(names)('writeStreamingXlsx keeps sheet name %j through a round trip', async (sheetName) => {
    const path = join(dir, `${names.indexOf(sheetName)}.xlsx`)
    await writeStreamingXlsx(path, spec, { sheetName, extraSheets: ['Notes & "More"'] })
    const bytes = new Uint8Array(await readFile(path))
    const result = await analyzeSource(new OoxmlStreamReader(), toInput('data.xlsx', bytes), ALLOCATION_PROFILE, {
      limits: DEFAULT_IMPORT_LIMITS,
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.summary.sheetName).toBe(sheetName)
  })
})
