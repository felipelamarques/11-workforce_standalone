import { parentPort } from 'node:worker_threads'
import { createImportHandler } from '../../src/infrastructure/worker/importHandler.ts'
import type { WorkerRequest } from '../../src/infrastructure/worker/protocol.ts'

if (parentPort === null) throw new Error('Must run as a worker thread')
const port = parentPort
const handler = createImportHandler((response) => port.postMessage(response))
port.on('message', (request: WorkerRequest) => handler.handle(request))
