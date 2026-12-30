import type { ColumnSpec, ColumnType } from '../../domain/spreadsheet/types.ts'
import { DEFAULT_IMPORT_LIMITS } from '../../domain/spreadsheet/limits.ts'
import { normalizeIdentifierKey } from '../../domain/spreadsheet/identifiers.ts'

const CHUNK_BITS = 16

export const NULL_DATE = -2_147_483_648

export type StoredValue = string | number | null

interface DateColumn {
  readonly kind: 'date'
  readonly chunks: Int32Array[]
}

interface NumberColumn {
  readonly kind: 'number'
  readonly chunks: Float64Array[]
}

interface StringColumn {
  readonly kind: 'string'
  readonly chunks: Uint32Array[]
  // Index 0 is reserved for null; repeated values are stored once.
  readonly values: string[]
  readonly index: Map<string, number>
}

type Column = DateColumn | NumberColumn | StringColumn

function createColumn(spec: ColumnSpec): Column {
  if (spec.type === 'date') return { kind: 'date', chunks: [] }
  if (spec.type === 'number' || spec.type === 'ratio') return { kind: 'number', chunks: [] }
  return { kind: 'string', chunks: [], values: [''], index: new Map() }
}

// Structured-clone DTO: no class instances or interning Maps on the wire.
export interface StoreTransferColumn {
  readonly field: string
  readonly type: ColumnType
  readonly chunks: readonly (Int32Array | Float64Array | Uint32Array)[]
  readonly values?: readonly string[]
}

export interface RecordStoreTransfer {
  readonly version: 1
  readonly rows: number
  readonly chunkBits: number
  readonly retainSourceRows: boolean
  readonly columns: readonly StoreTransferColumn[]
  readonly sourceRows: readonly Uint32Array[]
}

export interface ReadonlyRecordStore {
  readonly length: number
  columnIndex(field: string): number
  valueAt(column: number, row: number): StoredValue
  sourceRowAt(row: number): number | null
  comparisonKeyAt(field: string, row: number): string | null
  forEachDate(field: string, visit: (epochDay: number) => void): void
  estimatedBytes(): number
}

// Compact columnar storage for normalized records. Strings are interned per column.
export class RecordStore {
  private readonly columns: Column[]
  private readonly specs: readonly Pick<ColumnSpec, 'field' | 'type'>[]
  private sealed = false
  private readonly fieldIndex = new Map<string, number>()
  private readonly identifierFields = new Set<string>()
  private readonly sourceRows: Uint32Array[] = []
  private readonly retainSourceRows: boolean
  private readonly chunkBits: number
  private readonly chunkSize: number
  private readonly chunkMask: number
  private rows = 0

  constructor(specs: readonly ColumnSpec[], retainSourceRows = false, chunkBits = CHUNK_BITS) {
    if (!Number.isInteger(chunkBits) || chunkBits < 8 || chunkBits > CHUNK_BITS) {
      throw new RangeError('RecordStore chunk size is invalid.')
    }
    this.columns = specs.map(createColumn)
    this.specs = specs.map(({ field, type }) => ({ field, type }))
    this.retainSourceRows = retainSourceRows
    this.chunkBits = chunkBits
    this.chunkSize = 1 << chunkBits
    this.chunkMask = this.chunkSize - 1
    specs.forEach((spec, index) => {
      this.fieldIndex.set(spec.field, index)
      if (spec.type === 'id') this.identifierFields.add(spec.field)
    })
  }

  get length(): number {
    return this.rows
  }

  columnIndex(field: string): number {
    return this.fieldIndex.get(field) ?? -1
  }

  append(values: readonly StoredValue[], sourceRow?: number): void {
    if (this.sealed) throw new Error('RecordStore is read-only after transfer.')
    const offset = this.rows & this.chunkMask
    const isNewChunk = offset === 0

    if (this.retainSourceRows && isNewChunk) this.sourceRows.push(new Uint32Array(this.chunkSize))
    if (this.retainSourceRows && sourceRow !== undefined) {
      const chunk = this.sourceRows[this.sourceRows.length - 1]
      if (chunk !== undefined) chunk[offset] = sourceRow
    }

    this.columns.forEach((column, index) => {
      const value = values[index] ?? null
      switch (column.kind) {
        case 'date': {
          if (isNewChunk) column.chunks.push(new Int32Array(this.chunkSize))
          const chunk = column.chunks[column.chunks.length - 1]
          if (chunk) chunk[offset] = typeof value === 'number' ? value : NULL_DATE
          break
        }
        case 'number': {
          if (isNewChunk) column.chunks.push(new Float64Array(this.chunkSize))
          const chunk = column.chunks[column.chunks.length - 1]
          if (chunk) chunk[offset] = typeof value === 'number' ? value : Number.NaN
          break
        }
        case 'string': {
          if (isNewChunk) column.chunks.push(new Uint32Array(this.chunkSize))
          const chunk = column.chunks[column.chunks.length - 1]
          if (chunk) chunk[offset] = this.intern(column, value)
          break
        }
      }
    })
    this.rows += 1
  }

  // Dates are returned as days since 1970-01-01; blanks as null.
  valueAt(columnIndex: number, row: number): StoredValue {
    const column = this.columns[columnIndex]
    if (column === undefined || row < 0 || row >= this.rows) return null
    const chunk = column.chunks[row >> this.chunkBits]
    const cell = chunk?.[row & this.chunkMask]
    if (cell === undefined) return null

    switch (column.kind) {
      case 'date':
        return cell === NULL_DATE ? null : cell
      case 'number':
        return Number.isNaN(cell) ? null : cell
      case 'string':
        return cell === 0 ? null : (column.values[cell] ?? null)
    }
  }

  sourceRowAt(row: number): number | null {
    if (!this.retainSourceRows || row < 0 || row >= this.rows) return null
    return this.sourceRows[row >> this.chunkBits]?.[row & this.chunkMask] ?? null
  }

  comparisonKeyAt(field: string, row: number): string | null {
    if (!this.identifierFields.has(field)) return null
    const column = this.fieldIndex.get(field)
    const original = column === undefined ? null : this.valueAt(column, row)
    return typeof original === 'string' ? normalizeIdentifierKey(original) : null
  }

  forEachDate(field: string, visit: (epochDay: number) => void): void {
    const column = this.columns[this.columnIndex(field)]
    if (column?.kind !== 'date') return
    for (let row = 0; row < this.rows; row++) {
      const value = column.chunks[row >> this.chunkBits]?.[row & this.chunkMask]
      if (value !== undefined && value !== NULL_DATE) visit(value)
    }
  }

  estimatedBytes(): number {
    let bytes = this.sourceRows.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    for (const column of this.columns) {
      for (const chunk of column.chunks) bytes += chunk.byteLength
      if (column.kind === 'string') for (const text of column.values) bytes += text.length * 2 + 32
    }
    return bytes
  }

  // Called once after analysis and checksum calculation. The caller MUST transfer
  // these buffers, not clone them. A transferred/adopted store cannot be appended to.
  exportTransfer(): { readonly dto: RecordStoreTransfer; readonly buffers: ArrayBuffer[] } {
    if (this.sealed) throw new Error('RecordStore has already been sealed.')
    const buffers: ArrayBuffer[] = []
    const collect = (chunk: Int32Array | Float64Array | Uint32Array): void => {
      if (!(chunk.buffer instanceof ArrayBuffer)) throw new Error('Unexpected shared buffer.')
      buffers.push(chunk.buffer)
    }
    const columns = this.columns.map((column, index): StoreTransferColumn => {
      const spec = this.specs[index]!
      column.chunks.forEach(collect)
      return {
        ...spec,
        chunks: column.chunks,
        ...(column.kind === 'string' ? { values: column.values } : {}),
      }
    })
    this.sourceRows.forEach(collect)
    this.sealed = true
    return {
      dto: { version: 1, rows: this.rows, chunkBits: this.chunkBits, retainSourceRows: this.retainSourceRows,
        columns, sourceRows: this.sourceRows },
      buffers,
    }
  }

  // Adopt the actual received buffers. Validate shape and the contract projection,
  // including omission of optional columns, without materializing records or rebuilding
  // string interning maps. The trusted worker has already normalized cell contents.
  static adoptTransfer(dto: RecordStoreTransfer, contractColumns: readonly ColumnSpec[]): ReadonlyRecordStore {
    const invalid = (): never => { throw new Error('Invalid RecordStore transfer.') }
    if (!dto || dto.version !== 1 || !Number.isInteger(dto.rows) || dto.rows < 0 ||
      dto.rows > DEFAULT_IMPORT_LIMITS.maxRows || !Number.isInteger(dto.chunkBits) ||
      dto.chunkBits < 8 || dto.chunkBits > CHUNK_BITS || typeof dto.retainSourceRows !== 'boolean' ||
      !Array.isArray(dto.columns) || !Array.isArray(dto.sourceRows)) invalid()
    const size = 1 << dto.chunkBits
    const count = Math.ceil(dto.rows / size)
    const actual = new Set(dto.columns.map((column) => column.field))
    const specs = contractColumns.filter((spec) => actual.has(spec.field))
    if (specs.length !== dto.columns.length || specs.length === 0 ||
      contractColumns.some((spec) => spec.required && !actual.has(spec.field))) invalid()
    const store = new RecordStore(specs, dto.retainSourceRows, dto.chunkBits)
    const seen = new Set<ArrayBuffer>()
    const checkChunks = (chunks: readonly (Int32Array | Float64Array | Uint32Array)[], kind: Column['kind']): void => {
      if (!Array.isArray(chunks) || chunks.length !== count) invalid()
      for (const chunk of chunks) {
        if (!(kind === 'date' ? chunk instanceof Int32Array : kind === 'number' ? chunk instanceof Float64Array : chunk instanceof Uint32Array) ||
          chunk.length !== size || chunk.byteOffset !== 0 || !(chunk.buffer instanceof ArrayBuffer) ||
          chunk.byteLength !== chunk.buffer.byteLength || seen.has(chunk.buffer)) invalid()
        seen.add(chunk.buffer as ArrayBuffer)
      }
    }
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!
      const column = dto.columns[i]!
      const destination = store.columns[i]!
      if (column.field !== spec.field || column.type !== spec.type) invalid()
      checkChunks(column.chunks, destination.kind)
      if (destination.kind === 'string') {
        if (!Array.isArray(column.values) || column.values.length < 1 || column.values.length > dto.rows + 1 ||
          column.values[0] !== '' || column.values.some((value: unknown) => typeof value !== 'string')) invalid()
        store.columns[i] = { kind: 'string', chunks: column.chunks as Uint32Array[],
          values: column.values as string[], index: new Map() }
      } else {
        if (column.values !== undefined) invalid()
        if (destination.kind === 'date') store.columns[i] = { kind: 'date', chunks: column.chunks as Int32Array[] }
        else store.columns[i] = { kind: 'number', chunks: column.chunks as Float64Array[] }
      }
    }
    if (dto.retainSourceRows) checkChunks(dto.sourceRows, 'string')
    else if (dto.sourceRows.length !== 0) invalid()
    store.sourceRows.push(...dto.sourceRows)
    store.rows = dto.rows
    store.sealed = true
    return store
  }

  private intern(column: StringColumn, value: StoredValue): number {
    if (typeof value !== 'string') return 0
    const existing = column.index.get(value)
    if (existing !== undefined) return existing
    const next = column.values.length
    column.values.push(value)
    column.index.set(value, next)
    return next
  }
}
