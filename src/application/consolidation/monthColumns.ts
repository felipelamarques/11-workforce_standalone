import { OVERVIEW_FULL_PROFILE } from '../../domain/spreadsheet/profiles.ts'
import type { ColumnSpec } from '../../domain/spreadsheet/types.ts'
import { IC_FIELDS, type ConsolidationConfig } from './consolidationConfig.ts'

export const MONTH_FIELDS = [
  'employeeId', 'area', 'employeeName', 'jobTitle', 'jobFunction', 'profitCenter', 'branch', 'department',
  'capacity', 'availableHours', 'scheduledHours', 'scheduledInternalHours', ...IC_FIELDS,
  'chargedHours', 'chargedInternalHours', 'totalChargedHours', 'hoursGap', 'possibleHours', 'overdueOvertimeHours',
  'scheduledRatio', 'chargedRatio', 'totalChargedRatio', 'scheduledEngagementRevenue', 'scheduledOpportunityRevenue',
  'chargedRevenue', 'revenueGap', 'employeeStatus', 'contractType', 'performanceManager', 'professionalCategory',
] as const
export type MonthField = typeof MONTH_FIELDS[number]

export const MONTH_COLUMNS: readonly ColumnSpec[] = MONTH_FIELDS.map(field =>
  OVERVIEW_FULL_PROFILE.columns.find(column => column.field === field) ??
    { field, aliases: [field], type: field === 'area' ? 'text' : 'number', required: true, nullable: true })

const LABELS: Partial<Record<MonthField, string>> = {
  employeeId: 'Matrícula do profissional', area: 'Área', employeeName: 'Nome do profissional',
  jobTitle: 'Cargo', jobFunction: 'Função', profitCenter: 'ProfitCenter', branch: 'Filial',
  department: 'Departamento do profissional', capacity: 'Capacidade', availableHours: 'Disponibilidade',
  scheduledHours: 'Horas programadas', scheduledInternalHours: 'Horas programadas IC',
  chargedHours: 'Horas debitadas', chargedInternalHours: 'Horas debitadas IC',
  totalChargedHours: 'Total horas Debitadas Chargeable + IC', hoursGap: 'Gap de Horas', possibleHours: 'Horas possíveis',
  overdueOvertimeHours: 'Horas Inadimplentes (+) e HE (-)', scheduledRatio: '% Programado', chargedRatio: '% Débito Chargeable',
  totalChargedRatio: '% Débito Chargeable + IC', scheduledEngagementRevenue: 'Receita programada engagement',
  scheduledOpportunityRevenue: 'Receita programada oportunidade', chargedRevenue: 'Receita debitada', revenueGap: 'Gap de receita',
  employeeStatus: 'Status do profissional', contractType: 'Tipo de Contrato', performanceManager: 'PM',
  professionalCategory: 'Categoria do profissional',
}

export function monthLabels(config: ConsolidationConfig): string[] {
  return MONTH_FIELDS.map(field => LABELS[field] ?? config.internalCategories.find((_, i) => IC_FIELDS[i] === field)?.label ?? field)
}
