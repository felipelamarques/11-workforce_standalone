import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { ReaderLimitError } from '../../application/ports/spreadsheetReader.ts'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const EOCD_MIN = 22
const MAX_COMMENT = 0xffff
const UINT32_MAX = 0xffffffff
const UINT16_MAX = 0xffff

// Reads only the end-of-central-directory record and the central directory to
// enforce limits before decompression. Declared sizes can be forged; the limit
// on whole-file size and the runtime error mapping remain the second line of defense.
export function inspectZip(bytes: Uint8Array, limits: ImportLimits): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const lowest = Math.max(0, bytes.length - EOCD_MIN - MAX_COMMENT)

  let eocd = -1
  for (let offset = bytes.length - EOCD_MIN; offset >= lowest; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocd = offset
      break
    }
  }
  if (eocd < 0) throw new ReaderLimitError('CORRUPT_FILE', 'ZIP end-of-central-directory record not found.')

  const entries = view.getUint16(eocd + 10, true)
  const directorySize = view.getUint32(eocd + 12, true)
  const directoryOffset = view.getUint32(eocd + 16, true)

  if (entries === UINT16_MAX || directorySize === UINT32_MAX || directoryOffset === UINT32_MAX) {
    throw new ReaderLimitError('ZIP64_UNSUPPORTED', 'ZIP64 archives are not supported.')
  }
  if (entries > limits.maxArchiveEntries) {
    throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', `Archive has ${entries} entries.`)
  }
  if (directoryOffset + directorySize > bytes.length) {
    throw new ReaderLimitError('CORRUPT_FILE', 'ZIP central directory is out of bounds.')
  }

  let cursor = directoryOffset
  let total = 0
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) {
      throw new ReaderLimitError('CORRUPT_FILE', 'ZIP central directory is malformed.')
    }
    const flags = view.getUint16(cursor + 8, true)
    const compressed = view.getUint32(cursor + 20, true)
    const uncompressed = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)

    if (compressed === UINT32_MAX || uncompressed === UINT32_MAX) {
      throw new ReaderLimitError('ZIP64_UNSUPPORTED', 'ZIP64 entries are not supported.')
    }
    if ((flags & 1) !== 0) {
      throw new ReaderLimitError('PASSWORD_PROTECTED', 'The archive contains encrypted entries.')
    }
    if (uncompressed > limits.maxEntryUncompressedBytes) {
      throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', 'An archive entry exceeds the uncompressed size limit.')
    }
    if (uncompressed > 1024 * 1024 && uncompressed / Math.max(compressed, 1) > limits.maxCompressionRatio) {
      throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', 'An archive entry exceeds the compression ratio limit.')
    }
    total += uncompressed
    if (total > limits.maxTotalUncompressedBytes) {
      throw new ReaderLimitError('ARCHIVE_LIMIT_EXCEEDED', 'The archive exceeds the total uncompressed size limit.')
    }
    cursor += 46 + nameLength + extraLength + commentLength
  }
}
