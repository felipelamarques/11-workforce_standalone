import type { ImportFile } from '../../application/sources/SourceImportPort.ts'
import { ImportCancelledError } from '../../application/import/analyzeSource.ts'

// The manager validates size/extension before invoking read. FileReader.abort stops
// the actual pending browser read; File.arrayBuffer() cannot be physically cancelled.
export function browserImportFile(file: File): ImportFile {
  return {
    name: file.name,
    size: file.size,
    read(signal) {
      if (signal.aborted) return Promise.reject(new ImportCancelledError())
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader()
        const cleanup = (): void => {
          signal.removeEventListener('abort', cancel)
          reader.onload = null
          reader.onerror = null
          reader.onabort = null
        }
        const fail = (error: Error): void => { cleanup(); reject(error) }
        const cancel = (): void => {
          cleanup()
          if (reader.readyState === FileReader.LOADING) reader.abort()
          reject(new ImportCancelledError())
        }
        reader.onload = () => {
          const result = reader.result
          cleanup()
          if (result instanceof ArrayBuffer) resolve(result)
          else reject(new Error('File read did not return a buffer.'))
        }
        reader.onerror = () => fail(new Error('File could not be read.'))
        reader.onabort = () => fail(new ImportCancelledError())
        signal.addEventListener('abort', cancel, { once: true })
        try { reader.readAsArrayBuffer(file) }
        catch { fail(new Error('File could not be read.')) }
      })
    },
  }
}
