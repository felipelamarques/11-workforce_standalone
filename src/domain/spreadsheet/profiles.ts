import type { SourceProfile } from './types.ts'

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

export const OVERVIEW_PROFILE: SourceProfile = {
  id: 'overview',
  columns: [
    { field: 'employeeId', aliases: ['employee id', 'matricula'], type: 'id', required: true },
    { field: 'organizationUnit', aliases: ['organization unit', 'unit', 'unidade'], type: 'text', required: true },
    { field: 'role', aliases: ['role', 'cargo'], type: 'text', required: false },
    { field: 'status', aliases: ['status', 'situacao'], type: 'text', required: false },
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
