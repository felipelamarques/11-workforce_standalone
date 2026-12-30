import { ImportCancelledError, analyzeSource } from '../../application/import/analyzeSource.ts'
import { DEFAULT_IMPORT_LIMITS, type ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { PROFILES } from '../../domain/spreadsheet/profiles.ts'
import { parseProfileConfig } from '../../domain/spreadsheet/profileConfig.ts'
import type { SourceProfile } from '../../domain/spreadsheet/types.ts'
import { RoutingSpreadsheetReader } from '../spreadsheet/readerRouting.ts'
import { storeChecksum } from '../../application/import/storeChecksum.ts'
import type { WorkerRequest, WorkerResponse } from './protocol.ts'

export interface ImportHandler {
  handle(request: WorkerRequest): void
}

// Environment-neutral message handler; the Worker entry point only wires postMessage.
export function createImportHandler(
  post: (response: WorkerResponse) => void,
  limits: ImportLimits = DEFAULT_IMPORT_LIMITS,
): ImportHandler {
  const running = new Map<number, AbortController>()

  async function analyze(request: Extract<WorkerRequest, { type: 'analyze' }>): Promise<void> {
    let profile: SourceProfile | undefined
    if (request.profile !== undefined) {
      const parsed = parseProfileConfig(request.profile)
      if (!parsed.ok) {
        post({ type: 'failure', id: request.id, message: `Invalid profile configuration: ${parsed.errors.join(' ')}` })
        return
      }
      profile = parsed.profile
    } else if (Object.hasOwn(PROFILES, request.profileId)) {
      profile = PROFILES[request.profileId]
    }
    if (profile === undefined) {
      post({ type: 'failure', id: request.id, message: 'Unknown profile.' })
      return
    }
    const controller = new AbortController()
    running.set(request.id, controller)
    const reader = new RoutingSpreadsheetReader(request.engine ?? 'auto', request.config)
    try {
      const result = await analyzeSource(
        reader,
        { name: request.fileName, size: request.buffer.byteLength, read: () => Promise.resolve(request.buffer) },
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
