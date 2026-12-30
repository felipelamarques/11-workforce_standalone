import { ImportCancelledError, analyzeSource } from '../../application/import/analyzeSource.ts'
import { analyzeWorkbook } from '../../application/import/analyzeWorkbook.ts'
import { DEFAULT_IMPORT_LIMITS, type ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { PROFILES, WORKBOOK_CONTRACTS } from '../../domain/spreadsheet/profiles.ts'
import { parseProfileConfig, parseWorkbookContractConfig } from '../../domain/spreadsheet/profileConfig.ts'
import type { SourceProfile, WorkbookContract } from '../../domain/spreadsheet/types.ts'
import { RoutingSpreadsheetReader } from '../spreadsheet/readerRouting.ts'
import { storeChecksum } from '../../application/import/storeChecksum.ts'
import type { WorkerRequest, WorkerResponse } from './protocol.ts'

export interface ImportHandler {
  handle(request: WorkerRequest): void
}

function isContractInput(input: unknown): boolean {
  return typeof input === 'object' && input !== null && !Array.isArray(input) && Array.isArray((input as Record<string, unknown>)['tables'])
}

// Environment-neutral message handler; the Worker entry point only wires postMessage.
export function createImportHandler(
  post: (response: WorkerResponse) => void,
  limits: ImportLimits = DEFAULT_IMPORT_LIMITS,
): ImportHandler {
  const running = new Map<number, AbortController>()

  async function analyze(request: Extract<WorkerRequest, { type: 'analyze' }>): Promise<void> {
    let profile: SourceProfile | undefined
    let contract: WorkbookContract | undefined
    if (request.profile !== undefined) {
      if (isContractInput(request.profile)) {
        const parsed = parseWorkbookContractConfig(request.profile)
        if (!parsed.ok) {
          post({ type: 'failure', id: request.id, message: `Invalid workbook contract configuration: ${parsed.errors.join(' ')}` })
          return
        }
        contract = parsed.contract
      } else {
        const parsed = parseProfileConfig(request.profile)
        if (!parsed.ok) {
          post({ type: 'failure', id: request.id, message: `Invalid profile configuration: ${parsed.errors.join(' ')}` })
          return
        }
        profile = parsed.profile
      }
    } else if (Object.hasOwn(PROFILES, request.profileId)) {
      profile = PROFILES[request.profileId]
    } else if (Object.hasOwn(WORKBOOK_CONTRACTS, request.profileId)) {
      contract = WORKBOOK_CONTRACTS[request.profileId]
    }
    if (profile === undefined && contract === undefined) {
      post({ type: 'failure', id: request.id, message: 'Unknown profile.' })
      return
    }
    const controller = new AbortController()
    running.set(request.id, controller)
    const reader = new RoutingSpreadsheetReader(request.engine ?? 'auto', request.config)
    try {
      const source = { name: request.fileName, size: request.buffer.byteLength, read: () => Promise.resolve(request.buffer) }
      if (contract !== undefined) {
        const result = await analyzeWorkbook(reader, source, contract, { limits, signal: controller.signal })
        const engine = reader.engine
        const engineField = engine === undefined ? {} : { engine }
        if (!result.ok) {
          post({
            type: 'result',
            id: request.id,
            ok: false,
            issues: result.issues,
            diagnostics: result.diagnostics,
            ...engineField,
          })
          return
        }
        post({
          type: 'result',
          id: request.id,
          ok: true,
          summary: {
            kind: 'workbook-contract',
            ...result.summary,
            tables: result.summary.tables.map((tableSummary) => {
              const table = contract?.tables.find((candidate) => candidate.id === tableSummary.tableId)
              const store = result.stores.get(tableSummary.tableId)
              if (table === undefined || store === undefined) throw new Error('Workbook analysis returned an incomplete table result.')
              return {
                ...tableSummary,
                months: [...tableSummary.months.entries()],
                storeBytes: store.estimatedBytes(),
                outputChecksum: storeChecksum(store, table.columns.map((spec) => spec.field)),
              }
            }),
          },
          ...engineField,
        })
        return
      }

      if (profile === undefined) throw new Error('Import profile is unavailable.')
      const result = await analyzeSource(
        reader,
        source,
        profile,
        { limits, signal: controller.signal },
      )
      const engine = reader.engine
      const engineField = engine === undefined ? {} : { engine }
      if (!result.ok) {
        post({ type: 'result', id: request.id, ok: false, issues: result.issues, ...engineField })
        return
      }
      const { summary, store } = result
      post({
        type: 'result',
        id: request.id,
        ok: true,
        summary: {
          ...summary,
          months: [...summary.months.entries()],
          storeBytes: store.estimatedBytes(),
          outputChecksum: storeChecksum(store, profile.columns.map((spec) => spec.field)),
        },
        ...engineField,
      })
    } catch (error) {
      if (error instanceof ImportCancelledError) post({ type: 'cancelled', id: request.id })
      else post({ type: 'failure', id: request.id, message: error instanceof Error ? error.message : 'Unexpected error.' })
    } finally {
      running.delete(request.id)
    }
  }

  return {
    handle(request) {
      if (request.type === 'cancel') running.get(request.id)?.abort()
      else void analyze(request)
    },
  }
}
