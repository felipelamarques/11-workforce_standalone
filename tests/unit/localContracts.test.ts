import { expect, it } from 'vitest'
import { localContracts } from '../../src/application/sources/localContracts.ts'
import { DEFAULT_SOURCE_CONTRACTS } from '../../src/application/sources/sourceContracts.ts'
import { detectWorkbookSchemas } from '../../src/domain/spreadsheet/schemaDetection.ts'

it('adds a local header without mutating the default contract', () => {
  const contract = localContracts({ allocation: { scheduledHours: 'Booked time' } }).allocation
  const probes = [{ sheetName: 'Sample', rows: [['Project Name', 'Date', 'Employee ID', 'Booked time']] }]
  expect(detectWorkbookSchemas(probes, contract, 25).ok).toBe(true)
  expect(detectWorkbookSchemas(probes, DEFAULT_SOURCE_CONTRACTS.allocation, 25).ok).toBe(false)
})

it('rejects unknown fields, conflicting aliases and policy overrides', () => {
  expect(() => localContracts({ unknown: { name: 'Name' } })).toThrow()
  expect(() => localContracts({ overview: { unknown: 'Name' } })).toThrow()
  expect(() => localContracts({ allocation: { scheduledHours: 'DATE' } })).toThrow()
  expect(() => localContracts({ allocation: { scheduledHours: { required: false } } })).toThrow()
})

const detect = (row: string[]) => detectWorkbookSchemas([
  { sheetName: 'A', rows: [['Profit Center', 'Area']] },
  { sheetName: 'B', rows: [['Project', 'Category']] },
  { sheetName: 'C', rows: [row] },
], DEFAULT_SOURCE_CONTRACTS.mapping, 25)

it('ignores repeated words outside a candidate optional header', () => {
  const result = detect(['Area', 'Area'])
  expect(result.ok && result.schemas.size).toBe(2)
})

it('still rejects duplicate columns in a complete optional header', () => {
  const result = detect(['Key', 'Description', 'Area', 'Area'])
  expect(!result.ok && result.issues[0]?.code).toBe('AMBIGUOUS_HEADER')
})
