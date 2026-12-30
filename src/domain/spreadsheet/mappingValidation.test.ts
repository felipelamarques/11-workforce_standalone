import { describe, expect, it } from 'vitest'
import { validateAreaMappings, validateProjectMappings } from './mappingValidation.ts'

describe('mapping validation', () => {
  it('extracts profit-center keys, reports repeated mappings and blocks conflicting areas', () => {
    const issues = validateAreaMappings([
      { description: '00123 North', area: 'North', row: 2, sheet: 'Area' },
      { description: '00123 North duplicate', area: 'North', row: 3, sheet: 'Area' },
      { description: '00123 North conflict', area: 'South', row: 4, sheet: 'Area' },
      { description: 'No numeric key', area: 'West', row: 5, sheet: 'Area' },
    ])
    expect(issues.map((issue) => [issue.code, issue.severity, issue.row])).toEqual([
      ['INVALID_TEXT', 'row-error', 5],
      ['CONFLICTING_MAPPING', 'blocking', 4],
    ])
    expect(issues[1]?.relatedRows).toEqual([2, 3, 4])
    expect(issues[1]).toMatchObject({ table: 'area-mapping', sheet: 'Area' })
    expect(validateAreaMappings([
      { description: '00456 South', area: 'South', row: 2, sheet: 'Area' },
      { description: '00456 South duplicate', area: 'South', row: 3, sheet: 'Area' },
    ])).toEqual([expect.objectContaining({ code: 'DUPLICATE_BUSINESS_KEY', severity: 'warning' })])
  })

  it('uses configured project-key normalization and diagnoses categories without overwriting conflicts', () => {
    const issues = validateProjectMappings([
      { projectName: 'Café, Alpha', category: 'Internal', row: 2, sheet: 'Project' },
      { projectName: '  café,   alpha ', category: 'External', row: 7, sheet: 'Project' },
      { projectName: 'Unrelated', category: 'Unknown', row: 9, sheet: 'Project' },
    ], { caseSensitive: false, collapseWhitespace: true }, ['Internal', 'External'])
    expect(issues.map((issue) => [issue.code, issue.severity, issue.row])).toEqual([
      ['UNKNOWN_CATEGORY', 'row-error', 9],
      ['CONFLICTING_MAPPING', 'blocking', 7],
    ])
    expect(issues[1]?.relatedRows).toEqual([2, 7])
    expect(issues[1]).toMatchObject({ table: 'project-mapping', sheet: 'Project' })
  })
})
