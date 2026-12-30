import { normalizeHeader } from './headers.ts'
import type { CellValue, ColumnSpec, ImportIssue, SourceProfile, TableContract, WorkbookContract } from './types.ts'

export interface SheetProbe {
  readonly sheetName: string
  readonly rows: readonly (readonly CellValue[])[]
}

export interface DetectedSchema {
  readonly sheetName: string
  // 0-based index of the header row inside the sheet.
  readonly headerRowIndex: number
  readonly columnIndexByField: ReadonlyMap<string, number>
}

export type DetectionResult =
  | { readonly ok: true; readonly schema: DetectedSchema }
  | { readonly ok: false; readonly issues: readonly ImportIssue[] }

export type WorkbookDetectionResult =
  | { readonly ok: true; readonly schemas: ReadonlyMap<string, DetectedSchema> }
  | { readonly ok: false; readonly issues: readonly ImportIssue[] }

type SheetMatch =
  | { readonly status: 'match'; readonly schema: DetectedSchema }
  | { readonly status: 'ambiguous'; readonly field: string }
  | { readonly status: 'none'; readonly missing: readonly string[] }

function findColumns(headers: readonly string[], spec: ColumnSpec): number[] {
  const found: number[] = []
  const aliases = new Set(spec.aliases.map(normalizeHeader))
  headers.forEach((header, index) => {
    if (header !== '' && aliases.has(header)) found.push(index)
  })
  return found
}

function matchSheet(probe: SheetProbe, profile: SourceProfile, maxScanRows: number): SheetMatch {
  let bestMissing: readonly string[] | undefined
  const rows = probe.rows.slice(0, maxScanRows)

  for (const [rowIndex, row] of rows.entries()) {
    const headers = row.map(normalizeHeader)
    const columns = new Map<string, number>()
    const fieldByColumn = new Map<number, string>()
    const missing: string[] = []

    for (const spec of profile.columns) {
      const indices = findColumns(headers, spec)
      const first = indices[0]
      if (indices.length > 1) return { status: 'ambiguous', field: spec.field }
      if (first !== undefined) {
        const previousField = fieldByColumn.get(first)
        if (previousField !== undefined && previousField !== spec.field) return { status: 'ambiguous', field: spec.field }
        fieldByColumn.set(first, spec.field)
        columns.set(spec.field, first)
      }
      else if (spec.required) missing.push(spec.field)
    }

    if (missing.length === 0 && columns.size > 0) {
      return {
        status: 'match',
        schema: { sheetName: probe.sheetName, headerRowIndex: rowIndex, columnIndexByField: columns },
      }
    }
    if (bestMissing === undefined || missing.length < bestMissing.length) bestMissing = missing
  }

  return { status: 'none', missing: bestMissing ?? profile.columns.filter((c) => c.required).map((c) => c.field) }
}

function matchTableSheet(probe: SheetProbe, table: TableContract, maxScanRows: number): SheetMatch {
  // An unrelated data row can repeat a word used by an optional table.
  // Keep original row indexes and check ambiguity on complete candidates.
  if (!table.required) {
    const rows = probe.rows.slice(0, maxScanRows).map(row => {
      const headers = row.map(normalizeHeader)
      return table.columns.every(spec => !spec.required || findColumns(headers, spec).length > 0) ? row : []
    })
    return matchSheet({ ...probe, rows }, table, maxScanRows)
  }
  return matchSheet(probe, table, maxScanRows)
}

// Selects the single worksheet whose header row contains every required semantic
// header. Ambiguity is never resolved silently.
export function detectSchema(
  probes: readonly SheetProbe[],
  profile: SourceProfile,
  maxScanRows: number,
): DetectionResult {
  const matches: DetectedSchema[] = []
  let ambiguousField: string | undefined
  let bestMissing: readonly string[] | undefined

  for (const probe of probes) {
    const result = matchSheet(probe, profile, maxScanRows)
    if (result.status === 'match') matches.push(result.schema)
    else if (result.status === 'ambiguous') ambiguousField ??= result.field
    else if (bestMissing === undefined || result.missing.length < bestMissing.length) bestMissing = result.missing
  }

  const [only] = matches
  if (matches.length === 1 && only !== undefined) return { ok: true, schema: only }

  if (matches.length > 1) {
    return {
      ok: false,
      issues: [{
        severity: 'fatal',
        code: 'AMBIGUOUS_SHEET',
        message: `More than one worksheet matches the "${profile.id}" schema.`,
      }],
    }
  }

  if (ambiguousField !== undefined) {
    return {
      ok: false,
      issues: [{
        severity: 'fatal',
        code: 'AMBIGUOUS_HEADER',
        message: `More than one column matches the required field "${ambiguousField}".`,
        column: ambiguousField,
      }],
    }
  }

  return {
    ok: false,
    issues: [{
      severity: 'fatal',
      code: 'SCHEMA_NOT_FOUND',
      message: describeMismatch(profile, probes.length, maxScanRows, bestMissing ?? []),
    }],
  }
}

export function detectWorkbookSchemas(
  probes: readonly SheetProbe[],
  contract: WorkbookContract,
  maxScanRows: number,
): WorkbookDetectionResult {
  const issues: ImportIssue[] = []
  const schemas = new Map<string, DetectedSchema>()

  for (const table of contract.tables) {
    const matches: DetectedSchema[] = []
    const ambiguousFields = new Set<string>()
    let bestMissing: readonly string[] | undefined

    for (const probe of probes) {
      const result = matchTableSheet(probe, table, maxScanRows)
      if (result.status === 'match') matches.push(result.schema)
      else if (result.status === 'ambiguous') ambiguousFields.add(result.field)
      else if (bestMissing === undefined || result.missing.length < bestMissing.length) bestMissing = result.missing
    }

    let selected: DetectedSchema | undefined
    if (matches.length === 1) selected = matches[0]
    else if (matches.length > 1) {
      const aliases = new Set((table.worksheetAliases ?? []).map(normalizeHeader))
      const namedMatches = matches.filter((schema) => aliases.has(normalizeHeader(schema.sheetName)))
      if (namedMatches.length === 1) selected = namedMatches[0]
      else {
        issues.push({
          severity: 'fatal',
          code: 'AMBIGUOUS_TABLE',
          message: `More than one worksheet matches logical table "${table.id}".`,
          table: table.id,
        })
        continue
      }
    } else if (ambiguousFields.size > 0) {
      const field = [...ambiguousFields].sort()[0] ?? 'unknown'
      issues.push({
        severity: 'fatal',
        code: 'AMBIGUOUS_HEADER',
        message: `More than one column matches a field in logical table "${table.id}".`,
        table: table.id,
        column: field,
      })
      continue
    } else {
      if (!table.required) continue
      const missing = bestMissing ?? table.columns.filter((column) => column.required).map((column) => column.field)
      const hasPartialMatch = missing.length < table.columns.filter((column) => column.required).length
      issues.push({
        severity: 'fatal',
        code: hasPartialMatch ? 'MISSING_REQUIRED_COLUMN' : 'MISSING_REQUIRED_TABLE',
        message: hasPartialMatch
          ? `Logical table "${table.id}" is missing required columns: ${missing.join(', ')}.`
          : `Required logical table "${table.id}" was not found.`,
        table: table.id,
        ...(hasPartialMatch ? { column: missing.join(', ') } : {}),
      })
      continue
    }

    if (selected !== undefined) schemas.set(table.id, selected)
  }

  const assignedSheets = new Map<string, string>()
  for (const [tableId, schema] of schemas) {
    const prior = assignedSheets.get(schema.sheetName)
    if (prior !== undefined) {
      issues.push({
        severity: 'fatal',
        code: 'AMBIGUOUS_TABLE',
        message: `Worksheet assignment is ambiguous between logical tables "${prior}" and "${tableId}".`,
        table: tableId,
        sheet: schema.sheetName,
      })
    } else assignedSheets.set(schema.sheetName, tableId)
  }

  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, schemas }
}

// Only configuration-derived names and counts: workbook cell text is never echoed.
function describeMismatch(profile: SourceProfile, sheets: number, scanRows: number, missing: readonly string[]): string {
  const required = profile.columns.filter((c) => c.required).length
  const found = Math.max(0, required - missing.length)
  return `Profile "${profile.id}": no worksheet has all ${required} required headers (${sheets} sheet(s), first ${scanRows} row(s) scanned). Best match: ${found} of ${required}; missing fields: ${missing.join(', ') || 'n/a'}.`
}
