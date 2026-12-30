import type { ColumnSpec } from '../../domain/spreadsheet/types.ts'

const CHUNK_BITS = 16
const CHUNK_SIZE = 1 << CHUNK_BITS
const CHUNK_MASK = CHUNK_SIZE - 1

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
  private rows = 0

  constructor(specs: readonly ColumnSpec[]) {
    this.columns = specs.map(createColumn)
    specs.forEach((spec, index) => this.fieldIndex.set(spec.field, index))
  }

  get length(): number {
    return this.rows
  }

  columnIndex(field: string): number {
    return this.fieldIndex.get(field) ?? -1
  }

  append(values: readonly StoredValue[]): void {
    const offset = this.rows & CHUNK_MASK
    const isNewChunk = offset === 0

    this.columns.forEach((column, index) => {
      const value = values[index] ?? null
      switch (column.kind) {
        case 'date': {
          if (isNewChunk) column.chunks.push(new Int32Array(CHUNK_SIZE))
          const chunk = column.chunks[column.chunks.length - 1]
          if (chunk) chunk[offset] = typeof value === 'number' ? value : NULL_DATE
          break
        }
        case 'number': {
          if (isNewChunk) column.chunks.push(new Float64Array(CHUNK_SIZE))
          const chunk = column.chunks[column.chunks.length - 1]
          if (chunk) chunk[offset] = typeof value === 'number' ? value : Number.NaN
          break
        }
        case 'string': {
          if (isNewChunk) column.chunks.push(new Uint32Array(CHUNK_SIZE))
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
    const chunk = column.chunks[row >> CHUNK_BITS]
    const cell = chunk?.[row & CHUNK_MASK]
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

  forEachDate(field: string, visit: (epochDay: number) => void): void {
    const column = this.columns[this.columnIndex(field)]
    if (column?.kind !== 'date') return
    for (let row = 0; row < this.rows; row++) {
      const value = column.chunks[row >> CHUNK_BITS]?.[row & CHUNK_MASK]
      if (value !== undefined && value !== NULL_DATE) visit(value)
    }
  }

  estimatedBytes(): number {
    let bytes = 0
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
