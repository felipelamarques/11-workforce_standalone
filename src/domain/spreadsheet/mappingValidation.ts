import { extractProfitCenterCode, normalizeProjectName } from './identifiers.ts'
import type { ImportIssue, ProjectNameNormalization } from './types.ts'

export interface AreaMappingRow {
  readonly description: string
  readonly area: string
  readonly row: number
  readonly sheet: string
}

export interface ProjectMappingRow {
  readonly projectName: string
  readonly category: string
  readonly row: number
  readonly sheet: string
}

export function validateAreaMappings(
  rows: Iterable<AreaMappingRow>,
  tableId = 'area-mapping',
): readonly ImportIssue[] {
  const issues: ImportIssue[] = []
  const byCode = new Map<string, {
    readonly first: AreaMappingRow
    duplicates?: AreaMappingRow[]
    conflictRecord?: AreaMappingRow
  }>()
  for (const record of rows) {
    const code = extractProfitCenterCode(record.description)
    if (code === null) {
      issues.push({
        severity: 'row-error',
        code: 'INVALID_TEXT',
        message: 'Area mapping description has no leading numeric key.',
        table: tableId,
        sheet: record.sheet,
        row: record.row,
        column: 'profitCenterDescription',
      })
      continue
    }
    const group = byCode.get(code)
    if (group === undefined) byCode.set(code, { first: record })
    else {
      group.duplicates ??= [group.first]
      group.duplicates.push(record)
      if (record.area !== group.first.area) group.conflictRecord ??= record
    }
  }

  for (const group of byCode.values()) {
    if (group.duplicates === undefined) continue
    const rowsInGroup = group.duplicates.map((record) => record.row)
    const duplicate = group.conflictRecord ?? group.duplicates[1]
    if (duplicate === undefined) continue
    issues.push({
      severity: group.conflictRecord === undefined ? 'warning' : 'blocking',
      code: group.conflictRecord === undefined ? 'DUPLICATE_BUSINESS_KEY' : 'CONFLICTING_MAPPING',
      message: group.conflictRecord !== undefined
        ? 'A profit center key maps to conflicting areas.'
        : 'An identical area mapping is repeated.',
      table: tableId,
      sheet: duplicate.sheet,
      row: duplicate.row,
      relatedRows: rowsInGroup,
      column: 'profitCenterDescription',
    })
  }
  return issues
}

export function validateProjectMappings(
  rows: Iterable<ProjectMappingRow>,
  normalization: ProjectNameNormalization,
  allowedCategories?: readonly string[],
  tableId = 'project-mapping',
): readonly ImportIssue[] {
  const issues: ImportIssue[] = []
  const byProject = new Map<string, {
    readonly first: ProjectMappingRow
    duplicates?: ProjectMappingRow[]
    conflictRecord?: ProjectMappingRow
  }>()
  const allowed = allowedCategories === undefined ? undefined : new Set(allowedCategories)
  for (const record of rows) {
    if (allowed !== undefined && !allowed.has(record.category)) {
      issues.push({
        severity: 'row-error',
        code: 'UNKNOWN_CATEGORY',
        message: 'Project mapping category is not configured.',
        table: tableId,
        sheet: record.sheet,
        row: record.row,
        column: 'internalCategory',
      })
    }
    const key = normalizeProjectName(record.projectName, normalization)
    const group = byProject.get(key)
    if (group === undefined) byProject.set(key, { first: record })
    else {
      group.duplicates ??= [group.first]
      group.duplicates.push(record)
      if (record.category !== group.first.category) group.conflictRecord ??= record
    }
  }

  for (const group of byProject.values()) {
    if (group.duplicates === undefined) continue
    const rowsInGroup = group.duplicates.map((record) => record.row)
    const duplicate = group.conflictRecord ?? group.duplicates[1]
    if (duplicate === undefined) continue
    issues.push({
      severity: group.conflictRecord === undefined ? 'warning' : 'blocking',
      code: group.conflictRecord === undefined ? 'DUPLICATE_BUSINESS_KEY' : 'CONFLICTING_MAPPING',
      message: group.conflictRecord !== undefined
        ? 'A normalized project name maps to conflicting categories.'
        : 'An identical project mapping is repeated.',
      table: tableId,
      sheet: duplicate.sheet,
      row: duplicate.row,
      relatedRows: rowsInGroup,
      column: 'projectName',
    })
  }
  return issues
}
