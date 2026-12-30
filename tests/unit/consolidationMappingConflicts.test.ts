import { describe, expect, it } from 'vitest'
import { RecordStore, type StoredValue } from '../../src/application/import/recordStore.ts'
import { consolidateMonth } from '../../src/application/consolidation/consolidate.ts'
import { DEFAULT_CONSOLIDATION_CONFIG } from '../../src/application/consolidation/consolidationConfig.ts'
import {
  OVERVIEW_FULL_PROFILE,
  AVAILABILITY_CONTRACT_PROFILE,
  ALLOCATION_CONTRACT_PROFILE,
  AREA_MAPPING_PROFILE,
  PROJECT_MAPPING_PROFILE,
} from '../../src/domain/spreadsheet/profiles.ts'
import type { SourceProfile } from '../../src/domain/spreadsheet/types.ts'
import { isoToEpochDay } from '../../src/domain/spreadsheet/normalizers.ts'

const build = (profile: SourceProfile, rows: Record<string, StoredValue>[]) => {
  const store = new RecordStore(profile.columns, true)
  rows.forEach((row, index) => store.append(profile.columns.map(column => row[column.field] ?? null), index + 2))
  return store
}

describe('project mapping category conflicts', () => {
  it('reports conflicting unconfigured categories as a broken De-Para', async () => {
    const date = isoToEpochDay('2026-11-01')!
    const sources = {
      overview: build(OVERVIEW_FULL_PROFILE, [{
        employeeId: '1', startDate: date, endDate: date, profitCenter: '123', scheduledHours: 1,
        scheduledInternalHours: 1,
      }]),
      allocation: build(ALLOCATION_CONTRACT_PROFILE, [{
        employeeId: '1', date, projectName: 'project', scheduledHours: 1,
      }]),
      availability: build(AVAILABILITY_CONTRACT_PROFILE, [{ employeeId: '1', date, availableHours: 1 }]),
      areas: build(AREA_MAPPING_PROFILE, [{ profitCenterDescription: '123', area: 'North' }]),
      projects: build(PROJECT_MAPPING_PROFILE, [
        { projectName: 'Project', internalCategory: 'Future category A' },
        { projectName: 'project', internalCategory: 'Future category B' },
      ]),
    }

    await expect(consolidateMonth(sources, '2026-11', DEFAULT_CONSOLIDATION_CONFIG))
      .rejects.toThrow(/De\/Para quebrado: projeto "project" aponta para mais de uma categoria IC/)
  })
})
