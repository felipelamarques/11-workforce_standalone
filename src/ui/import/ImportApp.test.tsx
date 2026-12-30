import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import App from '../../App.tsx'
import { ImportManager } from '../../application/sources/ImportManager.ts'
import type { SourceImportPort } from '../../application/sources/SourceImportPort.ts'
import { RecordStore } from '../../application/import/recordStore.ts'

function createManager() {
  const port: SourceImportPort = {
    async importWorkbook(fileName, _buffer, contract) {
      if (fileName === 'broken.xlsx') {
        return { ok: false, issues: [{ severity: 'fatal', code: 'CORRUPT_FILE', message: 'Invalid workbook.' }] }
      }
      const stores = new Map<string, RecordStore>()
      const tables = contract.tables.filter((table) => table.required).map((table) => {
        const store = new RecordStore(table.columns)
        store.append(table.columns.map(() => 'Synthetic'))
        stores.set(table.id, store)
        return {
          tableId: table.id, sheetName: table.id, headerRow: 1, rowsRead: 1, rowsAccepted: 1,
          rowsRejected: 0, rowsBlank: 0, recordsRead: 1, recordsRetained: 1, recordsRejected: 0,
          recordsWithWarnings: 0, warningOccurrences: 0, months: [], issues: [],
          storeBytes: store.estimatedBytes(), outputChecksum: 'fixture',
        }
      })
      return { ok: true, contractId: contract.id, contractVersion: contract.version, stores,
        summary: { kind: 'workbook-contract', fileName, format: 'xlsx', tables, issues: [],
          timings: { parseMs: 1, normalizeMs: 1, totalMs: 2 } } }
    },
    dispose() {},
  }
  return new ImportManager(port)
}

const workbook = (name: string) => ({ name, size: 4, read: async () => new ArrayBuffer(4) })

describe('production import screen', () => {
  it('renders four actual file inputs and keeps consolidation disabled', () => {
    const html = renderToStaticMarkup(<App manager={createManager()} />)
    expect(html.match(/type="file"/g)).toHaveLength(4)
    for (const label of ['Visão Geral', 'Alocação', 'Disponibilidade', 'De-Para']) {
      expect(html).toContain('aria-label="Selecionar ' + label + '"')
    }
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Consolidar bases<\/button>/)
    expect(html).toContain('Licenças de terceiros')
  })

  it('renders the committed base independently of the failed replacement', async () => {
    const manager = createManager()
    expect(await manager.importSource('overview', workbook('previous.xlsx'))).toBe('committed')
    expect(await manager.importSource('overview', workbook('broken.xlsx'))).toBe('failed')
    const html = renderToStaticMarkup(<App manager={manager} />)
    expect(html).toContain('previous.xlsx')
    expect(html).toContain('broken.xlsx')
    expect(html).toContain('A base anterior foi mantida.')
    expect(html).toContain('aria-label="Trocar Visão Geral"')
  })

  it('shows a real active attempt, cancellation and disables selection while busy', () => {
    const manager = createManager()
    const pending = manager.importSource('overview', workbook('running.xlsx'))
    try {
      const html = renderToStaticMarkup(<App manager={manager} />)
      expect(html).toContain('aria-label="Cancelar importação de Visão Geral"')
      expect(html).toContain('aria-label="Processamento de Visão Geral"')
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Selecionar Alocação"/)
    } finally {
      manager.cancel('overview')
      manager.dispose()
    }
    return expect(pending).resolves.toBe('cancelled')
  })
})
