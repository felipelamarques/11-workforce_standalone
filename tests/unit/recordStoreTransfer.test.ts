import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import type { ColumnSpec } from '../../src/domain/spreadsheet/types.ts'
import { RecordStore, type RecordStoreTransfer } from '../../src/application/import/recordStore.ts'
import { storeChecksum } from '../../src/application/import/storeChecksum.ts'

const specs: readonly ColumnSpec[] = [
  { field: 'date', aliases: ['Date'], type: 'date', required: true },
  { field: 'employeeId', aliases: ['Employee'], type: 'id', required: true },
  { field: 'number', aliases: ['Number'], type: 'number', required: true },
  { field: 'ratio', aliases: ['Ratio'], type: 'ratio', required: true },
  { field: 'text', aliases: ['Text'], type: 'text', required: false },
]
const fields = specs.map((spec) => spec.field)

function makeStore(): RecordStore {
  const store = new RecordStore(specs, true, 8)
  for (let i = 0; i < 513; i++) store.append(
    [i % 3 === 0 ? null : i - 256, i % 2 === 0 ? '000123' : null,
      i % 3 === 0 ? null : -i - 0.5, i % 4 === 0 ? null : 0.25, i % 2 === 0 ? 'á' : ''],
    i + 2,
  )
  return store
}

describe('RecordStore transferable ownership', () => {
  it('round trips values, nulls, identifiers, dates, rows and checksums across chunks', () => {
    const store = makeStore()
    const checksum = storeChecksum(store, fields)
    const bytes = store.estimatedBytes()
    const expected = Array.from({ length: store.length }, (_, row) => ({
      values: fields.map((_, column) => store.valueAt(column, row)), source: store.sourceRowAt(row),
    }))
    const { dto, buffers } = store.exportTransfer()
    assert.equal(new Set(buffers).size, buffers.length)
    const received = structuredClone(dto, { transfer: buffers })
    assert.ok(buffers.every((buffer) => buffer.byteLength === 0))
    const adopted = RecordStore.adoptTransfer(received, specs)
    assert.equal(adopted.length, expected.length)
    assert.equal(adopted.estimatedBytes(), bytes)
    assert.equal(storeChecksum(adopted, fields), checksum)
    for (let row = 0; row < expected.length; row++) {
      assert.deepEqual(fields.map((_, column) => adopted.valueAt(column, row)), expected[row]?.values)
      assert.equal(adopted.sourceRowAt(row), expected[row]?.source)
    }
    assert.equal(adopted.comparisonKeyAt('employeeId', 512), '123')
    const dates: number[] = []
    adopted.forEachDate('date', (date) => dates.push(date))
    assert.deepEqual(dates, expected.flatMap((row) => typeof row.values[0] === 'number' ? [row.values[0]] : []))
    assert.throws(() => (adopted as RecordStore).append([1, 'x', 1, 1, 'x']), /read-only/)
    assert.throws(() => store.exportTransfer(), /sealed/)
  })

  it('adopts buffers instead of copying cell data', () => {
    const { dto } = makeStore().exportTransfer()
    const adopted = RecordStore.adoptTransfer(dto, specs)
    // Simulate mutation only within this ownership test; callers must relinquish DTOs.
    const chunk = dto.columns[2]?.chunks[0]
    assert.ok(chunk instanceof Float64Array)
    chunk[1] = 42
    assert.equal(adopted.valueAt(2, 1), 42)
  })

  it('allows omitted optional columns and zero rows', () => {
    const store = new RecordStore(specs.slice(0, 4), true, 8)
    const { dto } = store.exportTransfer()
    const adopted = RecordStore.adoptTransfer(dto, specs)
    assert.equal(adopted.length, 0)
    assert.equal(adopted.columnIndex('text'), -1)
  })

  it('rejects mismatched versions, columns, lengths, row numbers and buffer types', () => {
    const { dto } = makeStore().exportTransfer()
    const bad: RecordStoreTransfer[] = [
      { ...dto, version: 2 as 1 },
      { ...dto, rows: dto.rows + 256 },
      { ...dto, columns: dto.columns.slice(1) },
      { ...dto, sourceRows: [] },
      { ...dto, columns: dto.columns.map((column, index) => index === 0
        ? { ...column, chunks: column.chunks.map(() => new Float64Array(256)) } : column) },
      { ...dto, columns: dto.columns.map((column, index) => index === 1
        ? { ...column, values: ['wrong-null-sentinel'] } : column) },
      { ...dto, sourceRows: dto.sourceRows.map(() => new Uint32Array(255)) },
    ]
    for (const item of bad) assert.throws(() => RecordStore.adoptTransfer(item, specs), /Invalid RecordStore/)
  })
})
