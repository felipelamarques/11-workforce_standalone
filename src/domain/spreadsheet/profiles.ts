import type { SourceProfile, TableContract, WorkbookContract } from './types.ts'

// Minimal generic profiles. Aliases are configuration, not logic.
export const AVAILABILITY_PROFILE: SourceProfile = {
  id: 'availability',
  columns: [
    { field: 'date', aliases: ['date', 'data'], type: 'date', required: true },
    { field: 'employeeId', aliases: ['employee id', 'matricula'], type: 'id', required: true },
    { field: 'availableHours', aliases: ['available hours', 'horas disponiveis'], type: 'number', required: true },
  ],
}

export const ALLOCATION_PROFILE: SourceProfile = {
  id: 'allocation',
  columns: [
    { field: 'date', aliases: ['date', 'data'], type: 'date', required: true },
    { field: 'employeeId', aliases: ['employee id', 'matricula'], type: 'id', required: true },
    { field: 'scheduledHours', aliases: ['scheduled hours', 'horas programadas'], type: 'number', required: true },
    { field: 'projectName', aliases: ['project name', 'projeto'], type: 'text', required: true },
    { field: 'projectType', aliases: ['project type', 'tipo de projeto'], type: 'text', required: false },
  ],
}

export const AVAILABILITY_CONTRACT_PROFILE: SourceProfile = {
  id: 'availability',
  columns: AVAILABILITY_PROFILE.columns.map((column) => ({
    ...column,
    nullable: true,
    businessRelevant: true,
    missingValueSeverity: 'warning',
    retainRecordWhenMissing: true,
  })),
}

export const ALLOCATION_CONTRACT_PROFILE: SourceProfile = {
  id: 'allocation',
  columns: ALLOCATION_PROFILE.columns.map((column) => ({
    ...column,
    nullable: true,
    businessRelevant: true,
    missingValueSeverity: 'warning',
    retainRecordWhenMissing: true,
  })),
}

// Retained as the small Phase 1 Overview profile for compatibility.
export const OVERVIEW_PROFILE: SourceProfile = {
  id: 'overview',
  columns: [
    { field: 'employeeId', aliases: ['employee id', 'matricula'], type: 'id', required: true },
    { field: 'organizationUnit', aliases: ['organization unit', 'unit', 'unidade'], type: 'text', required: true },
    { field: 'role', aliases: ['role', 'cargo'], type: 'text', required: false },
    { field: 'status', aliases: ['status', 'situacao'], type: 'text', required: false },
  ],
}

const overviewColumn = (
  field: string,
  aliases: readonly string[],
  type: 'date' | 'id' | 'text' | 'number' | 'ratio',
  businessRelevant = true,
) => ({
  field,
  aliases,
  type,
  required: true,
  nullable: true,
  businessRelevant,
  ...(businessRelevant ? { missingValueSeverity: 'warning' as const } : {}),
  retainRecordWhenMissing: true,
})

export const OVERVIEW_FULL_PROFILE: SourceProfile = {
  id: 'overview-full',
  columns: [
    overviewColumn('startDate', ['start date', 'startDate', 'initial date'], 'date'),
    overviewColumn('endDate', ['end date', 'endDate', 'final date'], 'date'),
    overviewColumn('employeeId', ['employee id', 'employeeId', 'matricula'], 'id'),
    overviewColumn('employeeName', ['employee name', 'employeeName'], 'text', false),
    overviewColumn('jobTitle', ['job title', 'jobTitle'], 'text'),
    overviewColumn('jobFunction', ['job function', 'jobFunction'], 'text'),
    overviewColumn('profitCenter', ['profit center', 'profitCenter'], 'text'),
    overviewColumn('branch', ['branch'], 'text'),
    overviewColumn('department', ['department'], 'text'),
    overviewColumn('scheduledHours', ['scheduled hours', 'scheduledHours'], 'number'),
    overviewColumn('scheduledInternalHours', ['scheduled internal hours', 'scheduledInternalHours'], 'number'),
    overviewColumn('chargedHours', ['charged hours', 'chargedHours'], 'number'),
    overviewColumn('chargedInternalHours', ['charged internal hours', 'chargedInternalHours'], 'number'),
    overviewColumn('totalChargedHours', ['total charged hours', 'totalChargedHours'], 'number'),
    overviewColumn('hoursGap', ['hours gap', 'hoursGap'], 'number'),
    overviewColumn('possibleHours', ['possible hours', 'possibleHours'], 'number'),
    overviewColumn('overdueOvertimeHours', ['overdue overtime hours', 'overdueOvertimeHours'], 'number'),
    overviewColumn('scheduledRatio', ['scheduled ratio', 'scheduledRatio'], 'ratio'),
    overviewColumn('chargedRatio', ['charged ratio', 'chargedRatio'], 'ratio'),
    overviewColumn('totalChargedRatio', ['total charged ratio', 'totalChargedRatio'], 'ratio'),
    overviewColumn('scheduledEngagementRevenue', ['scheduled engagement revenue', 'scheduledEngagementRevenue'], 'number'),
    overviewColumn('scheduledOpportunityRevenue', ['scheduled opportunity revenue', 'scheduledOpportunityRevenue'], 'number'),
    overviewColumn('chargedRevenue', ['charged revenue', 'chargedRevenue'], 'number'),
    overviewColumn('revenueGap', ['revenue gap', 'revenueGap'], 'number'),
    overviewColumn('employeeStatus', ['employee status', 'employeeStatus'], 'text', false),
    overviewColumn('contractType', ['contract type', 'contractType'], 'text'),
    overviewColumn('performanceManager', ['performance manager', 'performanceManager'], 'text', false),
    overviewColumn('professionalCategory', ['professional category', 'professionalCategory'], 'text'),
  ],
}

// Generic mapping table (source code -> target code).
export const DEPARA_PROFILE: SourceProfile = {
  id: 'depara',
  columns: [
    { field: 'sourceCode', aliases: ['source code', 'from', 'de'], type: 'id', required: true },
    { field: 'targetCode', aliases: ['target code', 'to', 'para'], type: 'id', required: true },
    { field: 'description', aliases: ['description', 'descricao'], type: 'text', required: false },
  ],
}

export const PROFILES: Readonly<Record<string, SourceProfile>> = {
  availability: AVAILABILITY_PROFILE,
  allocation: ALLOCATION_PROFILE,
  overview: OVERVIEW_PROFILE,
  depara: DEPARA_PROFILE,
}

const asTable = (profile: SourceProfile, required: boolean, worksheetAliases: readonly string[] = []): TableContract => ({
  id: profile.id,
  required,
  columns: profile.columns,
  ...(worksheetAliases.length === 0 ? {} : { worksheetAliases }),
})

export const AREA_MAPPING_PROFILE: SourceProfile = {
  id: 'area-mapping',
  columns: [
    { field: 'profitCenterDescription', aliases: ['profit center description', 'profit center', 'description'], type: 'text', required: true, nullable: false },
    { field: 'area', aliases: ['area', 'target area'], type: 'text', required: true, nullable: false },
  ],
}

export const PROJECT_MAPPING_PROFILE: SourceProfile = {
  id: 'project-mapping',
  columns: [
    { field: 'projectName', aliases: ['project name', 'project'], type: 'text', required: true, nullable: false },
    { field: 'internalCategory', aliases: ['internal category', 'category'], type: 'text', required: true, nullable: false },
  ],
}

export const CONFIRMED_SUGGESTIONS_PROFILE: SourceProfile = {
  id: 'confirmed-suggestions',
  columns: [
    { field: 'mappingKey', aliases: ['mapping key', 'key'], type: 'text', required: true, nullable: false },
    { field: 'description', aliases: ['description'], type: 'text', required: true, nullable: true },
    { field: 'confirmedArea', aliases: ['confirmed area', 'area'], type: 'text', required: true, nullable: true },
  ],
}

const oneTableContract = (id: string, profile: SourceProfile, aliases: readonly string[] = []): WorkbookContract => ({
  id,
  version: '1',
  tables: [asTable(profile, true, aliases)],
})

export const AVAILABILITY_CONTRACT = oneTableContract('availability', AVAILABILITY_CONTRACT_PROFILE, ['availability'])
export const ALLOCATION_CONTRACT = oneTableContract('allocation', ALLOCATION_CONTRACT_PROFILE, ['allocation'])
export const OVERVIEW_CONTRACT: WorkbookContract = {
  id: 'overview',
  version: '1',
  tables: [{ ...asTable(OVERVIEW_FULL_PROFILE, true, ['overview']), id: 'overview' }],
}

export const MAPPING_WORKBOOK_CONTRACT: WorkbookContract = {
  id: 'mapping-workbook',
  version: '1',
  tables: [
    asTable(AREA_MAPPING_PROFILE, true, ['area mapping', 'areas']),
    {
      ...asTable(PROJECT_MAPPING_PROFILE, true, ['project mapping', 'projects']),
      projectNameNormalization: { caseSensitive: false, collapseWhitespace: true },
    },
    asTable(CONFIRMED_SUGGESTIONS_PROFILE, false, ['confirmed suggestions', 'suggestions']),
  ],
}

export const WORKBOOK_CONTRACTS: Readonly<Record<string, WorkbookContract>> = {
  availability: AVAILABILITY_CONTRACT,
  'allocation-contract': ALLOCATION_CONTRACT,
  'overview-contract': OVERVIEW_CONTRACT,
  'mapping-workbook': MAPPING_WORKBOOK_CONTRACT,
}
