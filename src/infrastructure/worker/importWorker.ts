import { createImportHandler } from './importHandler.ts'
import type { WorkerRequest, WorkerResponse } from './protocol.ts'

interface WorkerScope {
  onmessage: ((event: { data: WorkerRequest }) => void) | null
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope
const handler = createImportHandler((response, transfer) => scope.postMessage(response, transfer))
scope.onmessage = (event) => handler.handle(event.data)
