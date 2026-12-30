export interface ImportLimits {
  readonly maxFileBytes: number
  readonly maxArchiveEntries: number
  readonly maxEntryUncompressedBytes: number
  readonly maxTotalUncompressedBytes: number
  readonly maxCompressionRatio: number
  readonly maxSheets: number
  readonly maxRows: number
  readonly maxColumns: number
  readonly maxCellChars: number
  readonly maxHeaderScanRows: number
  readonly maxIssueSamplesPerCode: number
}

const MIB = 1024 * 1024

// Provisional values, to be calibrated by the benchmarks.
export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxFileBytes: 256 * MIB,
  maxArchiveEntries: 1000,
  maxEntryUncompressedBytes: 1536 * MIB,
  maxTotalUncompressedBytes: 2048 * MIB,
  maxCompressionRatio: 100,
  maxSheets: 20,
  maxRows: 1_048_576,
  maxColumns: 1024,
  maxCellChars: 32_767,
  maxHeaderScanRows: 25,
  maxIssueSamplesPerCode: 5,
}
