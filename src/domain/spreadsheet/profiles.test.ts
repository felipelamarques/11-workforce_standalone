import { describe, expect, it } from 'vitest'
import {
  ALLOCATION_PROFILE,
  OVERVIEW_FULL_PROFILE,
  OVERVIEW_PROFILE,
  WORKBOOK_CONTRACTS,
} from './profiles.ts'

describe('generic source contracts', () => {
  it('keeps the lightweight Phase 1 Overview profile and defines all 28 downstream fields separately', () => {
    expect(OVERVIEW_PROFILE.columns).toHaveLength(4)
    expect(OVERVIEW_FULL_PROFILE.columns).toHaveLength(28)
    expect(OVERVIEW_FULL_PROFILE.columns.filter((column) => column.required)).toHaveLength(28)
    expect(OVERVIEW_FULL_PROFILE.columns.find((column) => column.field === 'employeeId')).toMatchObject({
      nullable: true,
      businessRelevant: true,
      missingValueSeverity: 'warning',
      retainRecordWhenMissing: true,
    })
    expect(OVERVIEW_FULL_PROFILE.columns.find((column) => column.field === 'scheduledHours')?.nullable).toBe(true)
  })

  it('keeps the Phase 1 allocation profile strict while the new contract permits an empty project value', () => {
    expect(ALLOCATION_PROFILE.columns.find((column) => column.field === 'projectName')?.nullable).toBeUndefined()
    const allocation = WORKBOOK_CONTRACTS['allocation-contract']?.tables[0]
    expect(allocation?.columns.find((column) => column.field === 'projectName')).toMatchObject({
      required: true,
      nullable: true,
      businessRelevant: true,
      missingValueSeverity: 'warning',
      retainRecordWhenMissing: true,
    })
  })

  it('does not include employee area overrides in the operational mapping workbook', () => {
    expect(WORKBOOK_CONTRACTS['mapping-workbook']?.tables.map((table) => table.id)).toEqual([
      'area-mapping',
      'project-mapping',
      'confirmed-suggestions',
    ])
  })
})
