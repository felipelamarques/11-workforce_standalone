import { describe, expect, it } from 'vitest'
import { competenceCandidates, intersectCompetences } from './competence.ts'

describe('competence', () => {
  it('orders candidates by record count with shares', () => {
    const candidates = competenceCandidates(new Map([['2024-02', 10], ['2024-03', 90]]))
    expect(candidates[0]).toEqual({ competence: '2024-03', records: 90, share: 0.9 })
  })

  it('intersects months across sources', () => {
    expect(intersectCompetences([['2024-03', '2024-02'], ['2024-03'], ['2024-03', '2024-04']])).toEqual(['2024-03'])
    expect(intersectCompetences([['2024-02'], ['2024-03']])).toEqual([])
    expect(intersectCompetences([])).toEqual([])
  })
})
