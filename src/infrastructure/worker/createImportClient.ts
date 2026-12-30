import InlineImportWorker from './importWorker.ts?worker&inline'
import { WorkerImportClient, type WorkerLike } from './WorkerImportClient.ts'
import { WorkerSourceImportPort } from './WorkerSourceImportPort.ts'

// Called by the future production composition root, not a component.
export function createSourceImportPort(): WorkerSourceImportPort {
  return new WorkerSourceImportPort(new WorkerImportClient(() => new InlineImportWorker() as unknown as WorkerLike))
}
