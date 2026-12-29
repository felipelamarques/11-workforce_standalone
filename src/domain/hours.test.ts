import { describe, expect, it } from 'vitest'
import { sumHours } from './hours.ts'

describe('sumHours', () => {
  it('sums hours correctly', () => {
    expect(sumHours([40, 24, 16])).toBe(80)
  })

  it('returns zero for an empty list', () => {
    expect(sumHours([])).toBe(0)
  })

  it('supports fractional hours', () => {
    expect(sumHours([7.5, 8, 4.5])).toBe(20)
  })

  it('supports zero values', () => {
    expect(sumHours([0, 8, 0])).toBe(8)
  })
})
