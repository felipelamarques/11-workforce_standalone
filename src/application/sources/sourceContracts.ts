import {
  ALLOCATION_CONTRACT, AVAILABILITY_CONTRACT, OVERVIEW_CONTRACT, MAPPING_WORKBOOK_CONTRACT,
} from '../../domain/spreadsheet/profiles.ts'
import type { WorkbookContract } from '../../domain/spreadsheet/types.ts'
import type { SourceRole } from '../../domain/sources/sourceRole.ts'

export type SourceContracts = Readonly<Record<SourceRole, WorkbookContract>>

// Generic contracts only. An authorized local configuration can be injected later.
export const DEFAULT_SOURCE_CONTRACTS: SourceContracts = {
  overview: OVERVIEW_CONTRACT,
  allocation: ALLOCATION_CONTRACT,
  availability: AVAILABILITY_CONTRACT,
  mapping: MAPPING_WORKBOOK_CONTRACT,
}
