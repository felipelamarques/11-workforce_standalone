import { createImportHandler } from './importHandler.ts'
import type { WorkerRequest, WorkerResponse } from './protocol.ts'

interface WorkerScope {
  onmessage: ((event: { data: WorkerRequest }) => void) | null
  postMessage(message: WorkerResponse): void
}

const scope = globalThis as unknown as WorkerScope
const handler = createImportHandler((response) => scope.postMessage(response))
scope.onmessage = (event) => handler.handle(event.data)
