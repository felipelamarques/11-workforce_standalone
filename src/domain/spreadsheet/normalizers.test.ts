import { describe, expect, it } from 'vitest'
import { epochDayToIso, excelSerialToEpochDay, isoToEpochDay, normalizeCell } from './normalizers.ts'
import type { NormalizeContext } from './normalizers.ts'

const ctx: NormalizeContext = { dateSystem: '1900', maxCellChars: 100 }

describe('date normalization', () => {
  it('converts 1900-system serials', () => {
    expect(epochDayToIso(excelSerialToEpochDay(45352, '1900') ?? 0)).toBe('2024-03-01')
    expect(epochDayToIso(excelSerialToEpochDay(59, '1900') ?? 0)).toBe('1900-02-28')
    expect(epochDayToIso(excelSerialToEpochDay(61, '1900') ?? 0)).toBe('1900-03-01')
  })

  it('rejects the nonexistent 1900-02-29 and out-of-range serials', () => {
    expect(excelSerialToEpochDay(60, '1900')).toBeNull()
    expect(excelSerialToEpochDay(0, '1900')).toBeNull()
    expect(excelSerialToEpochDay(-5, '1900')).toBeNull()
    expect(excelSerialToEpochDay(Number.NaN, '1900')).toBeNull()
  })

  it('converts 1904-system serials', () => {
    expect(epochDayToIso(excelSerialToEpochDay(43890, '1904') ?? 0)).toBe('2024-03-01')
  })

  it('floors fractional serials', () => {
    expect(excelSerialToEpochDay(45352.75, '1900')).toBe(excelSerialToEpochDay(45352, '1900'))
  })

  it('accepts only strict ISO text dates', () => {
    expect(isoToEpochDay('2024-02-29')).not.toBeNull()
    expect(isoToEpochDay('2023-02-29')).toBeNull()
    expect(isoToEpochDay('01/03/2024')).toBeNull()
  })
})

describe('normalizeCell', () => {
  it('keeps zeros and negatives as valid numbers', () => {
    expect(normalizeCell(0, 'number', ctx)).toEqual({ kind: 'value', value: 0 })
    expect(normalizeCell(-2.5, 'number', ctx)).toEqual({ kind: 'value', value: -2.5 })
  })

  it('treats null and whitespace as blank', () => {
    expect(normalizeCell(null, 'text', ctx).kind).toBe('blank')
    expect(normalizeCell('   ', 'text', ctx).kind).toBe('blank')
  })

  it('preserves leading zeros in text identifiers', () => {
    expect(normalizeCell(' 00123 ', 'id', ctx)).toEqual({ kind: 'value', value: '00123' })
  })

  it('accepts safe integer ids and rejects unsafe or fractional ones', () => {
    expect(normalizeCell(42, 'id', ctx)).toEqual({ kind: 'value', value: '42' })
    expect(normalizeCell(2 ** 60, 'id', ctx)).toEqual({ kind: 'invalid', code: 'INVALID_ID' })
    expect(normalizeCell(1.5, 'id', ctx)).toEqual({ kind: 'invalid', code: 'INVALID_ID' })
  })

  it('parses decimal text without silent coercion of garbage', () => {
    expect(normalizeCell('1,5', 'number', ctx)).toEqual({ kind: 'value', value: 1.5 })
    expect(normalizeCell('1.5h', 'number', ctx)).toEqual({ kind: 'invalid', code: 'INVALID_NUMBER' })
    expect(normalizeCell(true, 'number', ctx)).toEqual({ kind: 'invalid', code: 'INVALID_NUMBER' })
  })

  it('converts percent text to a ratio', () => {
    expect(normalizeCell('12,5%', 'ratio', ctx)).toEqual({ kind: 'value', value: 0.125 })
    expect(normalizeCell(0.5, 'ratio', ctx)).toEqual({ kind: 'value', value: 0.5 })
  })

  it('keeps ratio units explicit and rejects ambiguous locale text unless configured', () => {
    const strict = { ...ctx, strictNumericText: true }
    expect(normalizeCell(0.5, 'ratio', strict)).toEqual({ kind: 'value', value: 0.5 })
    expect(normalizeCell(1.25, 'ratio', strict)).toEqual({ kind: 'value', value: 1.25 })
    expect(normalizeCell('50%', 'ratio', strict)).toEqual({ kind: 'value', value: 0.5 })
    expect(normalizeCell('125%', 'ratio', strict)).toEqual({ kind: 'value', value: 1.25 })
    expect(normalizeCell('1,25', 'number', strict)).toEqual({ kind: 'invalid', code: 'INVALID_NUMBER' })
    expect(normalizeCell('1.234,50', 'number', {
      ...strict,
      numericText: { decimalSeparator: ',', groupSeparator: '.' },
    })).toEqual({ kind: 'value', value: 1234.5 })
  })

  it('flags cell errors and oversize text', () => {
    expect(normalizeCell({ error: '#N/A' }, 'text', ctx)).toEqual({ kind: 'invalid', code: 'CELL_ERROR' })
    expect(normalizeCell('x'.repeat(101), 'text', ctx)).toEqual({ kind: 'invalid', code: 'CELL_TOO_LONG' })
  })
})
