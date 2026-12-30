import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { SourceRegistry } from '../../src/application/sources/SourceRegistry.ts'
import { RecordStore } from '../../src/application/import/recordStore.ts'
import { DEFAULT_SOURCE_CONTRACTS } from '../../src/application/sources/sourceContracts.ts'
import type { SourceImportResult } from '../../src/application/sources/SourceImportPort.ts'
import { countSession, countSource, formatBytes, formatCount, presentSource } from '../../src/ui/import/importPresentation.ts'

function mappingResult(): Extract<SourceImportResult, { ok: true }> {
  const contract = DEFAULT_SOURCE_CONTRACTS.mapping
  const stores = new Map<string, RecordStore>()
  const tables = contract.tables.filter((table) => table.required).map((table) => {
    const store = new RecordStore(table.columns)
    store.append(table.columns.map(() => 'Synthetic'))
    stores.set(table.id, store)
    return {
      tableId: table.id, sheetName: table.id, headerRow: 1, rowsRead: 2, rowsAccepted: 1,
      rowsRejected: 1, rowsBlank: 0, recordsRead: 2, recordsRetained: 1,
      recordsRejected: 1, recordsWithWarnings: 1, warningOccurrences: 2,
      months: [], issues: [], storeBytes: store.estimatedBytes(), outputChecksum: 'fixture',
    }
  })
  return {
    ok: true, contractId: contract.id, contractVersion: contract.version, stores,
    summary: { kind: 'workbook-contract', fileName: 'mapping.xlsx', format: 'xlsx', tables,
      issues: [], timings: { parseMs: 1, normalizeMs: 1, totalMs: 2 } },
  }
}

describe('import display metadata', () => {
  it('shows empty and active attempts without inventing retained records', () => {
    const registry = new SourceRegistry()
    assert.equal(presentSource(registry.getSnapshot().sources.mapping).label, 'Aguardando arquivo')
    registry.begin('mapping', { kind: 'running', operationId: 1, fileName: 'mapping.xlsx', fileBytes: 4, startedAt: 0 })
    assert.equal(presentSource(registry.getSnapshot().sources.mapping).tone, 'progress')
    assert.equal(countSession(registry.getSnapshot()).retained, 0)
    registry.cancel('mapping', 1, 1)
    assert.equal(presentSource(registry.getSnapshot().sources.mapping).label, 'Cancelado')
  })

  it('counts each mapping table once and reports retained warnings/rejections', () => {
    const registry = new SourceRegistry()
    registry.begin('mapping', { kind: 'running', operationId: 1, fileName: 'mapping.xlsx', fileBytes: 4, startedAt: 0 })
    registry.commit('mapping', 1, mappingResult(), 1)
    const snapshot = registry.getSnapshot()
    assert.equal(snapshot.readyCount, 1)
    assert.deepEqual(countSession(snapshot), { read: 4, retained: 2, rejected: 2, warnings: 4 })
    assert.equal(presentSource(snapshot.sources.mapping).tone, 'warning')
    assert.deepEqual(countSource(snapshot.sources.mapping.committed), countSession(snapshot))
  })

  it('keeps the committed summary while replacing and after a failed replacement', () => {
    const registry = new SourceRegistry()
    registry.begin('mapping', { kind: 'running', operationId: 1, fileName: 'mapping.xlsx', fileBytes: 4, startedAt: 0 })
    registry.commit('mapping', 1, mappingResult(), 1)
    const before = countSession(registry.getSnapshot())
    registry.begin('mapping', { kind: 'running', operationId: 2, fileName: 'broken.xlsx', fileBytes: 4, startedAt: 2 })
    assert.equal(presentSource(registry.getSnapshot().sources.mapping).label, 'Substituindo')
    assert.deepEqual(countSession(registry.getSnapshot()), before)
    registry.fail('mapping', 2, [{ severity: 'fatal', code: 'CORRUPT_FILE', message: 'Invalid file.' }], [], 3)
    assert.deepEqual(countSession(registry.getSnapshot()), before)
    assert.equal(registry.getSnapshot().sources.mapping.committed?.fileName, 'mapping.xlsx')
    registry.reset()
    assert.deepEqual(countSession(registry.getSnapshot()), { read: 0, retained: 0, rejected: 0, warnings: 0 })
  })

  it('uses pt-BR numbers and labels binary memory estimates accurately', () => {
    assert.equal(formatCount(12345), '12.345')
    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(1536), '1,5 KiB')
    assert.equal(formatBytes(1048576), '1 MiB')
  })
})
