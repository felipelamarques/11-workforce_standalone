import { normalizeHeader } from './headers.ts'
import type { CellValue, ColumnSpec, ImportIssue, SourceProfile } from './types.ts'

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

type SheetMatch =
  | { readonly status: 'match'; readonly schema: DetectedSchema }
  | { readonly status: 'ambiguous'; readonly field: string }
  | { readonly status: 'none'; readonly missing: readonly string[] }

function findColumns(headers: readonly string[], spec: ColumnSpec): number[] {
  const found: number[] = []
  headers.forEach((header, index) => {
    if (header !== '' && spec.aliases.includes(header)) found.push(index)
  })
  return found
}

function matchSheet(probe: SheetProbe, profile: SourceProfile, maxScanRows: number): SheetMatch {
  let bestMissing: readonly string[] | undefined
  const rows = probe.rows.slice(0, maxScanRows)

  for (const [rowIndex, row] of rows.entries()) {
    const headers = row.map(normalizeHeader)
    const columns = new Map<string, number>()
    const missing: string[] = []

    for (const spec of profile.columns) {
      const indices = findColumns(headers, spec)
      const first = indices[0]
      if (indices.length > 1) return { status: 'ambiguous', field: spec.field }
      if (first !== undefined) columns.set(spec.field, first)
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

// Only configuration-derived names and counts: workbook cell text is never echoed.
function describeMismatch(profile: SourceProfile, sheets: number, scanRows: number, missing: readonly string[]): string {
  const required = profile.columns.filter((c) => c.required).length
  const found = Math.max(0, required - missing.length)
  return `Profile "${profile.id}": no worksheet has all ${required} required headers (${sheets} sheet(s), first ${scanRows} row(s) scanned). Best match: ${found} of ${required}; missing fields: ${missing.join(', ') || 'n/a'}.`
}
