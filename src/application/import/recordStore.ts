import type { ColumnSpec } from '../../domain/spreadsheet/types.ts'
import { normalizeIdentifierKey } from '../../domain/spreadsheet/identifiers.ts'

const CHUNK_BITS = 16

export const NULL_DATE = -2_147_483_648

type StoredValue = string | number | null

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

// Compact columnar storage for normalized records. Strings are interned per column.
export class RecordStore {
  private readonly columns: Column[]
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
