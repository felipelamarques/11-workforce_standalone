import { ImportBusyError } from '../../domain/sources/importBusyError.ts'
export { ImportBusyError } from '../../domain/sources/importBusyError.ts'
import { ImportCancelledError } from '../../application/import/analyzeSource.ts'
import type { EngineSelection } from '../spreadsheet/readerRouting.ts'
import type { SheetJsReaderConfig } from '../spreadsheet/sheetJsReader.ts'
import type { WorkerRequest, WorkerResponse } from './protocol.ts'

export interface WorkerLike {
  onmessage: ((event: { data: WorkerResponse }) => void) | null
  onerror: ((event: unknown) => void) | null
  onmessageerror?: ((event: unknown) => void) | null
  postMessage(message: WorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

export class ImportTimeoutError extends Error {
  constructor() {
    super('Import timed out')
    this.name = 'ImportTimeoutError'
  }
}

export interface ClientAnalyzeOptions {
  readonly profileId: string
  readonly profile?: unknown
  readonly fileName: string
  readonly buffer: ArrayBuffer
  readonly retainStores?: boolean
  readonly config?: SheetJsReaderConfig
  readonly engine?: EngineSelection
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

// Runs one analysis at a time in a worker. A second concurrent call is rejected with
// ImportBusyError and the active import is left untouched. Abort and timeout terminate the
// worker (hard stop, frees all memory); a fresh worker is created on the next call.
export class WorkerImportClient {
  private readonly factory: () => WorkerLike
  private worker: WorkerLike | undefined
  private nextId = 1
  private busy = false
  private abortActive: (() => void) | undefined

  constructor(factory: () => WorkerLike) {
    this.factory = factory
  }

  analyze(options: ClientAnalyzeOptions): Promise<Extract<WorkerResponse, { type: 'result' }>> {
    if (this.busy) return Promise.reject(new ImportBusyError())
    if (options.signal?.aborted === true) return Promise.reject(new ImportCancelledError())

    let worker: WorkerLike
    try {
      worker = this.worker ?? (this.worker = this.factory())
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('Worker initialization failed'))
    }
    const id = this.nextId++
    this.busy = true

    return new Promise((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        worker.onmessage = null
        worker.onerror = null
        if ('onmessageerror' in worker) worker.onmessageerror = null
        this.busy = false
        this.abortActive = undefined
        action()
      }
      const kill = (error: Error): void => {
        finish(() => {
          worker.terminate()
          if (this.worker === worker) this.worker = undefined
          reject(error)
        })
      }
      const onAbort = (): void => kill(new ImportCancelledError())
      this.abortActive = onAbort

      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (options.timeoutMs !== undefined) timer = setTimeout(() => kill(new ImportTimeoutError()), options.timeoutMs)

      worker.onmessage = ({ data }) => {
        if (data.id !== id) return
        if (data.type === 'result') finish(() => resolve(data))
        else if (data.type === 'cancelled') kill(new ImportCancelledError())
        else finish(() => reject(new Error(data.message)))
      }
      worker.onerror = () => kill(new Error('Worker crashed'))
      if ('onmessageerror' in worker) worker.onmessageerror = () => kill(new Error('Worker message could not be decoded'))

      try {
        worker.postMessage(
          {
            type: 'analyze',
            id,
            profileId: options.profileId,
            ...(options.profile === undefined ? {} : { profile: options.profile }),
            fileName: options.fileName,
            buffer: options.buffer,
            ...(options.retainStores === undefined ? {} : { retainStores: options.retainStores }),
            ...(options.config === undefined ? {} : { config: options.config }),
            ...(options.engine === undefined ? {} : { engine: options.engine }),
          },
          [options.buffer],
        )
      } catch (error) {
        kill(error instanceof Error ? error : new Error('Worker rejected the request'))
      }
    })
  }

  // Cancels an active import (its promise rejects) before releasing the worker.
  dispose(): void {
    this.abortActive?.()
    this.worker?.terminate()
    this.worker = undefined
  }
}
