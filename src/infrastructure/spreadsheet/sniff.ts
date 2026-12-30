export type Container = 'zip' | 'cfb'

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte)

// SheetJS accepts almost any input (HTML, CSV, garbage), so the container is
// identified from magic bytes before any parsing happens.
export function sniffContainer(bytes: Uint8Array): Container | null {
  if (startsWith(bytes, ZIP_SIGNATURE)) return 'zip'
  if (startsWith(bytes, CFB_SIGNATURE)) return 'cfb'
  return null
}

export type SupportedExtension = 'xls' | 'xlsx'

export function supportedExtension(fileName: string): SupportedExtension | null {
  const match = /\.([^./\\]+)$/.exec(fileName)
  const extension = match?.[1]?.toLowerCase()
  return extension === 'xls' || extension === 'xlsx' ? extension : null
}
