import { epochDayToMonth, normalizeCell } from '../../domain/spreadsheet/normalizers.ts'
import { resolveMissingValuePolicy } from '../../domain/spreadsheet/missingValuePolicy.ts'
import { detectSchema } from '../../domain/spreadsheet/schemaDetection.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import type { ColumnSpec, ImportIssue, IssueCode, SourceProfile, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'
import type { SpreadsheetInput, SpreadsheetReader } from '../ports/spreadsheetReader.ts'
import { ReaderLimitError } from '../ports/spreadsheetReader.ts'
import { RecordStore } from './recordStore.ts'

export class ImportCancelledError extends Error {
  constructor() {
    super('Import cancelled')
    this.name = 'ImportCancelledError'
  }
}

export interface AnalyzeOptions {
  readonly limits: ImportLimits
  readonly batchSize?: number
  readonly signal?: AbortSignal
  readonly now?: () => number
}

export interface IssueSummary {
  readonly code: IssueCode
  readonly count: number
  readonly samples: readonly ImportIssue[]
}

export interface ImportSummary {
  readonly fileName: string
  readonly format: SpreadsheetFormat
  readonly sheetName: string
  readonly headerRow: number
  readonly rowsRead: number
  readonly rowsAccepted: number
  readonly rowsRejected: number
  readonly rowsBlank: number
  readonly recordsRead: number
  readonly recordsRetained: number
  readonly recordsRejected: number
  readonly recordsWithWarnings: number
  readonly warningOccurrences: number
  // Header detection only scans the first rows of every sheet; unselected sheets are not imported.
  readonly sheetsInspected: number
  readonly headerScanRows: number
  readonly months: ReadonlyMap<string, number>
  readonly issues: readonly IssueSummary[]
  readonly timings: { readonly parseMs: number; readonly normalizeMs: number; readonly totalMs: number }
}

export type AnalysisResult =
  | { readonly ok: true; readonly summary: ImportSummary; readonly store: RecordStore }
  | { readonly ok: false; readonly issues: readonly ImportIssue[] }

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

class IssueCollector {
  private readonly counts = new Map<IssueCode, number>()
  private readonly samples = new Map<IssueCode, ImportIssue[]>()

  private readonly maxSamples: number

  constructor(maxSamples: number) {
    this.maxSamples = maxSamples
  }

  add(issue: ImportIssue): void {
    this.counts.set(issue.code, (this.counts.get(issue.code) ?? 0) + 1)
    const list = this.samples.get(issue.code) ?? []
    if (list.length < this.maxSamples) {
      list.push(issue)
      this.samples.set(issue.code, list)
    }
  }

  summary(): IssueSummary[] {
    return [...this.counts.entries()].map(([code, count]) => ({
      code,
      count,
      samples: this.samples.get(code) ?? [],
    }))
  }
}

// Opens, detects schema, streams rows in batches, normalizes and stores them.
// Rejected rows are counted and sampled, never silently corrected.
export async function analyzeSource(
  reader: SpreadsheetReader,
  input: SpreadsheetInput,
  profile: SourceProfile,
  options: AnalyzeOptions,
): Promise<AnalysisResult> {
  const { limits, signal } = options
  const now = options.now ?? (() => performance.now())
  const batchSize = options.batchSize ?? 5000
  const started = now()
  const check = (): void => {
    if (signal?.aborted === true) throw new ImportCancelledError()
  }

  check()
  const opened = await reader.open(input, limits)
  if (!opened.ok) return { ok: false, issues: opened.issues }
  const workbook = opened.workbook

  try {
    const probes = []
    for (const sheetName of workbook.sheetNames) {
      check()
      probes.push({ sheetName, rows: await workbook.probe(sheetName, limits.maxHeaderScanRows) })
    }

    const detection = detectSchema(probes, profile, limits.maxHeaderScanRows)
    if (!detection.ok) return { ok: false, issues: detection.issues }
    const { schema } = detection

    const specs = profile.columns.filter((spec) => schema.columnIndexByField.has(spec.field))
    const columns = specs.map((spec) => schema.columnIndexByField.get(spec.field) ?? 0)
    const store = new RecordStore(specs)
    const collector = new IssueCollector(limits.maxIssueSamplesPerCode)
    const months = new Map<string, number>()
    const dateColumn = specs.findIndex((spec) => spec.type === 'date')
    const record: (string | number | null)[] = new Array<string | number | null>(specs.length).fill(null)

    let rowsRead = 0
    let accepted = 0
    let rejected = 0
    let blank = 0
    let recordsWithWarnings = 0
    let warningOccurrences = 0
    const normalizeStart = now()
    const parseAtStart = workbook.metrics().parseMs

    for await (const batch of workbook.readRows({
      sheetName: schema.sheetName,
      firstRowIndex: schema.headerRowIndex + 1,
      columns,
      batchSize,
    })) {
      check()
      for (const [offset, row] of batch.rows.entries()) {
        const rowNumber = batch.firstRow + offset
        rowsRead += 1
        let rowBlank = true
        let rowValid = true
        const missingFields: string[] = []
        const missingWarnings: { readonly field: string; readonly severity: NonNullable<ColumnSpec['missingValueSeverity']> }[] = []

        for (const [i, spec] of specs.entries()) {
          const cell = row[i] ?? null
          const result = normalizeCell(cell, spec.type, {
            dateSystem: batch.dateSystem,
            maxCellChars: limits.maxCellChars,
          })
          if (result.kind === 'blank') {
            record[i] = null
            const policy = resolveMissingValuePolicy(spec)
            if (policy.diagnosticSeverity !== undefined) {
              missingWarnings.push({ field: spec.field, severity: policy.diagnosticSeverity })
            } else if (!policy.retainRecord) {
              missingFields.push(spec.field)
            }
            if (!policy.retainRecord) rowValid = false
            continue
          }
          rowBlank = false
          if (result.kind === 'invalid') {
            rowValid = false
            collector.add({
              severity: 'row-error',
              code: result.code,
              message: `Invalid value in column "${spec.field}".`,
              sheet: schema.sheetName,
              row: rowNumber,
              column: spec.field,
            })
            record[i] = null
          } else {
            record[i] = result.value
          }
        }

        if (rowBlank) {
          blank += 1
          continue
        }
        let rowWarningOccurrences = 0
        for (const missing of missingWarnings) {
          collector.add({
            severity: missing.severity,
            code: 'MISSING_VALUE',
            message: `Missing value in business-relevant column "${missing.field}".`,
            sheet: schema.sheetName,
            row: rowNumber,
            column: missing.field,
          })
          if (missing.severity === 'warning') rowWarningOccurrences += 1
        }
        if (rowWarningOccurrences > 0) {
          recordsWithWarnings += 1
          warningOccurrences += rowWarningOccurrences
        }
        for (const field of missingFields) {
          collector.add({
            severity: 'row-error',
            code: 'MISSING_VALUE',
            message: `Missing required value in column "${field}".`,
            sheet: schema.sheetName,
            row: rowNumber,
            column: field,
          })
        }
        if (!rowValid || missingFields.length > 0) {
          rejected += 1
          continue
        }

        accepted += 1
        store.append(record)
        const day = dateColumn >= 0 ? record[dateColumn] : null
        if (typeof day === 'number') {
          const month = epochDayToMonth(day)
          months.set(month, (months.get(month) ?? 0) + 1)
        }
      }
      await yieldToEventLoop()
    }

    const parseMs = workbook.metrics().parseMs
    const end = now()
    return {
      ok: true,
      store,
      summary: {
        fileName: input.name,
        format: workbook.format,
        sheetName: schema.sheetName,
        headerRow: schema.headerRowIndex + 1,
        rowsRead,
        rowsAccepted: accepted,
        rowsRejected: rejected,
        rowsBlank: blank,
        recordsRead: rowsRead - blank,
        recordsRetained: accepted,
        recordsRejected: rejected,
        recordsWithWarnings,
        warningOccurrences,
        sheetsInspected: probes.length,
        headerScanRows: limits.maxHeaderScanRows,
        months,
        issues: collector.summary(),
        timings: {
          parseMs,
          normalizeMs: Math.max(0, end - normalizeStart - (parseMs - parseAtStart)),
          totalMs: end - started,
        },
      },
    }
  } catch (error) {
    if (error instanceof ReaderLimitError) {
      return { ok: false, issues: [{ severity: 'fatal', code: error.code, message: error.message }] }
    }
    if (error instanceof RangeError) {
      return {
        ok: false,
        issues: [{ severity: 'fatal', code: 'RESOURCE_EXHAUSTED', message: 'The file exceeds the memory available for processing.' }],
      }
    }
    throw error
  } finally {
    workbook.close()
  }
}
