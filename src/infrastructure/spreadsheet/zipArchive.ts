import { ReaderLimitError } from '../../application/ports/spreadsheetReader.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { Crc32 } from './crc32.ts'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const READ_CHUNK = 64 * 1024

export interface ZipEntry {
  readonly name: string
  readonly method: 0 | 8
  readonly crc32: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localOffset: number
}

// Counts bytes that were actually produced by decompression, across all entries.
export class ByteBudget {
  private used = 0
  private readonly limit: number

  constructor(limit: number) {
    this.limit = limit
  }

  consume(bytes: number): void {
    this.used += bytes
    if (this.used > this.limit) {
      throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', 'The decompressed data exceeds the total size limit.')
    }
  }
}

function safeName(name: string): boolean {
  if (name === '' || name.startsWith('/') || name.includes('\\') || name.includes('\0') || /^[A-Za-z]:/.test(name)) return false
  return !name.split('/').some((segment) => segment === '..' || segment === '.')
}

// Parses the central directory. inspectZip has already enforced the size and entry limits.
export function readZipDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 0xffff); offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocd = offset
      break
    }
  }
  if (eocd < 0) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP end-of-central-directory record not found.')
  const count = view.getUint16(eocd + 10, true)
  let cursor = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries = new Map<string, ZipEntry>()

  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) {
      throw new ReaderLimitError('CORRUPT_FILE', 'ZIP central directory is malformed.')
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    if ((flags & 1) !== 0) throw new ReaderLimitError('PASSWORD_PROTECTED', 'The archive contains encrypted entries.')
    if (method !== 0 && method !== 8) {
      throw new ReaderLimitError('UNSUPPORTED_FORMAT', `Unsupported ZIP compression method ${method}.`)
    }
    if (cursor + 46 + nameLength > bytes.length) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP entry name is out of bounds.')
    let name: string
    try {
      name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    } catch {
      throw new ReaderLimitError('CORRUPT_FILE', 'ZIP entry name is not valid UTF-8.')
    }
    if (!name.endsWith('/')) {
      if (!safeName(name)) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP entry path is not allowed.')
      if (entries.has(name)) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP archive has duplicate entry names.')
      entries.set(name, {
        name,
        method,
        crc32: view.getUint32(cursor + 16, true),
        compressedSize: view.getUint32(cursor + 20, true),
        uncompressedSize: view.getUint32(cursor + 24, true),
        localOffset: view.getUint32(cursor + 42, true),
      })
    }
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function compressedBytes(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const header = entry.localOffset
  if (header + 30 > bytes.length || view.getUint32(header, true) !== LOCAL_SIGNATURE) {
    throw new ReaderLimitError('CORRUPT_FILE', 'ZIP local header is malformed.')
  }
  const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true)
  const end = start + entry.compressedSize
  if (end > bytes.length) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP entry data is out of bounds.')
  return bytes.subarray(start, end)
}

function sourceStream(data: Uint8Array): ReadableStream<Uint8Array<ArrayBuffer>> {
  let offset = 0
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= data.length) {
        controller.close()
        return
      }
      const end = Math.min(offset + READ_CHUNK, data.length)
      controller.enqueue(data.slice(offset, end) as Uint8Array<ArrayBuffer>)
      offset = end
    },
  })
}

// Streams the decompressed entry. Actual output is counted against the budget and the
// declared size while it is produced, and CRC-32 plus final size are verified at the end,
// so a forged header or a truncated entry can never be reported as a success.
export async function* streamEntry(
  bytes: Uint8Array,
  entry: ZipEntry,
  limits: ImportLimits,
  budget: ByteBudget,
): AsyncGenerator<Uint8Array> {
  const source = sourceStream(compressedBytes(bytes, entry))
  const stream = entry.method === 8 ? source.pipeThrough(new DecompressionStream('deflate-raw')) : source
  const reader = stream.getReader()
  const crc = new Crc32()
  const entryLimit = Math.min(limits.maxEntryUncompressedBytes, entry.uncompressedSize)
  let total = 0
  try {
    for (;;) {
      let result: ReadableStreamReadResult<Uint8Array>
      try {
        result = await reader.read()
      } catch {
        throw new ReaderLimitError('CORRUPT_FILE', 'A ZIP entry could not be decompressed.')
      }
      if (result.done) break
      total += result.value.length
      if (total > entryLimit) {
        throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', 'A ZIP entry exceeds its declared or allowed size.')
      }
      budget.consume(result.value.length)
      crc.update(result.value)
      yield result.value
    }
    if (total !== entry.uncompressedSize) throw new ReaderLimitError('CORRUPT_FILE', 'A ZIP entry has an unexpected size.')
    if (crc.digest() !== entry.crc32) throw new ReaderLimitError('CORRUPT_FILE', 'A ZIP entry failed the CRC-32 check.')
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
