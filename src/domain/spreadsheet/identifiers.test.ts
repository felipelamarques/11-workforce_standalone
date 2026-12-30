import { describe, expect, it } from 'vitest'
import {
  extractProfitCenterCode,
  inspectIdentifierGroups,
  normalizeIdentifierKey,
  normalizeProjectName,
} from './identifiers.ts'

describe('business key normalization', () => {
  it('preserves original identifiers while producing comparison keys without numeric coercion', () => {
    expect(normalizeIdentifierKey('000123')).toBe('123')
    expect(normalizeIdentifierKey('123')).toBe('123')
    expect(normalizeIdentifierKey('0000')).toBe('0')
    expect(normalizeIdentifierKey('ABC001')).toBe('ABC001')
    expect(inspectIdentifierGroups([
      { original: '000123', row: 2 },
      { original: '123', row: 7 },
      { original: 'ABC001', row: 8 },
      { original: 'ABC001', row: 9 },
    ])).toEqual([
      { comparisonKey: '123', originalValues: ['000123', '123'], rows: [2, 7], kind: 'normalization-collision' },
      { comparisonKey: 'ABC001', originalValues: ['ABC001'], rows: [8, 9], kind: 'exact-repeat' },
    ])
  })

  it('normalizes project names deterministically without removing accents or punctuation', () => {
    expect(normalizeProjectName('  CAFÉ, Team  A ', { caseSensitive: false, collapseWhitespace: true })).toBe('café, team a')
    expect(normalizeProjectName('cafe, team a', { caseSensitive: false, collapseWhitespace: true })).not.toBe('café, team a')
  })

  it('extracts only the leading numeric profit-center code', () => {
    expect(extractProfitCenterCode(' 00123 — North')).toBe('00123')
    expect(extractProfitCenterCode('North 00123')).toBeNull()
  })
})
