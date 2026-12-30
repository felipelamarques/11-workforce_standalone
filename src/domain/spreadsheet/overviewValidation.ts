import { epochDayToMonth } from './normalizers.ts'
import { normalizeIdentifierKey } from './identifiers.ts'
import type { ImportIssue } from './types.ts'

export interface OverviewIdentityRecord {
  readonly employeeId: string
  readonly startDate: number
  readonly endDate: number
  readonly row: number
  readonly sheet: string
}

export type OverviewDuplicateResult =
  | { readonly ok: true; readonly issues: readonly ImportIssue[] }
  | { readonly ok: false; readonly issue: ImportIssue }

export function validateOverviewDuplicates(
  rows: Iterable<OverviewIdentityRecord>,
  competence?: string,
  tableId = 'overview',
): OverviewDuplicateResult {
  if (competence !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(competence)) {
    return {
      ok: false,
      issue: {
        severity: 'fatal',
        code: 'INVALID_COMPETENCE',
        message: 'Competence must use the YYYY-MM format.',
      },
    }
  }

  const byBusinessKey = new Map<string, {
    readonly firstRow: number
    readonly firstSheet: string
    readonly firstIdentifier: string
    duplicateRows?: { readonly row: number; readonly sheet: string; readonly employeeId: string }[]
  }>()
  for (const record of rows) {
    if (competence !== undefined) {
      const startMonth = epochDayToMonth(record.startDate)
      const endMonth = epochDayToMonth(record.endDate)
      if (startMonth !== competence || endMonth !== competence) continue
    }
    const key = `${normalizeIdentifierKey(record.employeeId)}\u0000${record.startDate}\u0000${record.endDate}`
    const group = byBusinessKey.get(key)
    if (group === undefined) {
      byBusinessKey.set(key, {
        firstRow: record.row,
        firstSheet: record.sheet,
        firstIdentifier: record.employeeId,
      })
    }
    else {
      group.duplicateRows ??= [{
        row: group.firstRow,
        sheet: group.firstSheet,
        employeeId: group.firstIdentifier,
      }]
      group.duplicateRows.push({ row: record.row, sheet: record.sheet, employeeId: record.employeeId })
    }
  }

  const issues: ImportIssue[] = []
  for (const group of byBusinessKey.values()) {
    if (group.duplicateRows === undefined) continue
    const relatedRows = group.duplicateRows.map((record) => record.row)
    const duplicate = group.duplicateRows[1]
    if (duplicate === undefined) continue
    issues.push({
      severity: 'warning',
      code: 'DUPLICATE_BUSINESS_KEY',
      message: 'The normalized employee identifier and date range occur more than once.',
      table: tableId,
      sheet: duplicate.sheet,
      row: duplicate.row,
      relatedRows,
      identifierMatch: group.duplicateRows.some((record) => record.employeeId !== group.firstIdentifier)
        ? 'normalized-equivalent'
        : 'exact',
      column: 'employeeId',
    })
  }
  return { ok: true, issues }
}
