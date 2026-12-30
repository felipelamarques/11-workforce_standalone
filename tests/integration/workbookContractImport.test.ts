import { describe, expect, it } from 'vitest'
import { analyzeWorkbook } from '../../src/application/import/analyzeWorkbook.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../src/domain/spreadsheet/limits.ts'
import type { WorkbookContract } from '../../src/domain/spreadsheet/types.ts'
import { OoxmlStreamReader } from '../../src/infrastructure/spreadsheet/ooxmlStreamReader.ts'
import { readZipDirectory } from '../../src/infrastructure/spreadsheet/zipArchive.ts'
import { buildWorkbook, toInput } from '../fixtures/workbookBuilder.ts'

const contract: WorkbookContract = {
  id: 'two-tables',
  version: '1',
  tables: [
    {
      id: 'first',
      required: true,
      columns: [{ field: 'keyA', aliases: ['keyA'], type: 'text', required: true, nullable: false }],
    },
    {
      id: 'second',
      required: true,
      columns: [{ field: 'keyB', aliases: ['keyB'], type: 'text', required: true, nullable: false }],
    },
  ],
}

describe('multi-table OOXML workbook lifecycle', () => {
  it('applies the actual decompressed-byte budget across probes and all logical tables', async () => {
    const repeated = Array.from({ length: 2000 }, (_, index) => [`first-${index}`])
    const repeatedSecond = Array.from({ length: 2000 }, (_, index) => [`second-${index}`])
    const bytes = buildWorkbook([
      { name: 'First', rows: [['keyA'], ...repeated] },
      { name: 'Second', rows: [['keyB'], ...repeatedSecond] },
    ])
    const declaredBytes = [...readZipDirectory(bytes)].reduce((total, [, entry]) => total + entry.uncompressedSize, 0)
    const result = await analyzeWorkbook(
      new OoxmlStreamReader(),
      toInput('multi.xlsx', bytes),
      contract,
      {
        limits: {
          ...DEFAULT_IMPORT_LIMITS,
          maxHeaderScanRows: 2001,
          maxTotalUncompressedBytes: declaredBytes + 1,
        },
      },
    )
    expect(!result.ok && result.issues[0]?.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
  })
})
