import { ImportCancelledError } from './analyzeSource.ts'
import type { IssueSummary } from './analyzeSource.ts'
import { RecordStore } from './recordStore.ts'
import { ReaderLimitError, type SpreadsheetInput, type SpreadsheetReader, type OpenWorkbook } from '../ports/spreadsheetReader.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { epochDayToMonth, normalizeCell } from '../../domain/spreadsheet/normalizers.ts'
import { resolveMissingValuePolicy } from '../../domain/spreadsheet/missingValuePolicy.ts'
import { extractProfitCenterCode } from '../../domain/spreadsheet/identifiers.ts'
import { detectWorkbookSchemas, type DetectedSchema, type SheetProbe } from '../../domain/spreadsheet/schemaDetection.ts'
import { validateAreaMappings, validateProjectMappings } from '../../domain/spreadsheet/mappingValidation.ts'
import { validateOverviewDuplicates } from '../../domain/spreadsheet/overviewValidation.ts'
import type { ColumnSpec, ImportIssue, IssueCode, TableContract, WorkbookContract, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'

// Smaller chunks avoid reserving a full legacy block for sparse logical tables.
const MULTI_TABLE_CHUNK_BITS = 10

export interface AnalyzeWorkbookOptions {
  readonly limits: ImportLimits
  readonly batchSize?: number
  readonly signal?: AbortSignal
  readonly now?: () => number
}

export interface WorkbookTableSummary {
  readonly tableId: string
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
  readonly months: ReadonlyMap<string, number>
  readonly issues: readonly IssueSummary[]
}

export interface WorkbookImportSummary {
  readonly fileName: string
  readonly format: SpreadsheetFormat
  readonly tables: readonly WorkbookTableSummary[]
  readonly issues: readonly IssueSummary[]
  readonly timings: { readonly parseMs: number; readonly normalizeMs: number; readonly totalMs: number }
}

export type WorkbookAnalysisResult =
  | {
      readonly ok: true
      readonly summary: WorkbookImportSummary
      readonly stores: ReadonlyMap<string, RecordStore>
    }
  | {
      readonly ok: false
      readonly issues: readonly ImportIssue[]
      readonly diagnostics: readonly IssueSummary[]
    }

class IssueCollector {
  private readonly counts = new Map<IssueCode, number>()
  private readonly samples = new Map<IssueCode, ImportIssue[]>()
  private readonly maxSamples: number
  private blockingCount = 0

  constructor(maxSamples: number) {
    this.maxSamples = maxSamples
  }

  add(issue: ImportIssue): void {
    this.counts.set(issue.code, (this.counts.get(issue.code) ?? 0) + 1)
    if (issue.severity === 'fatal' || issue.severity === 'blocking') this.blockingCount += 1
    const samples = this.samples.get(issue.code) ?? []
    if (samples.length < this.maxSamples) {
      samples.push(issue)
      this.samples.set(issue.code, samples)
    }
  }

  summary(): IssueSummary[] {
    return [...this.counts.entries()].map(([code, count]) => ({
      code,
      count,
      samples: this.samples.get(code) ?? [],
    }))
  }

  sampleIssues(): ImportIssue[] {
    return [...this.samples.values()].flat()
  }

  hasBlockingIssues(): boolean {
    return this.blockingCount > 0
  }
}

interface MutableTableSummary {
  readonly tableId: string
  readonly sheetName: string
  readonly headerRow: number
  rowsRead: number
  rowsAccepted: number
  rowsRejected: number
  rowsBlank: number
  readonly warningRows: Set<number>
  warningOccurrences: number
  readonly months: Map<string, number>
  readonly issues: IssueCollector
}

interface TableAnalysisContext {
  readonly workbook: OpenWorkbook
  readonly table: TableContract
  readonly schema: DetectedSchema
  readonly limits: ImportLimits
  readonly batchSize: number
  readonly checkCancelled: () => void
  readonly globalIssues: IssueCollector
  readonly totalRows: { value: number }
}

const fieldIndex = (specs: readonly ColumnSpec[], field: string): number => specs.findIndex((spec) => spec.field === field)

function collectIssue(
  globalIssues: IssueCollector,
  summary: MutableTableSummary,
  issue: ImportIssue,
): void {
  globalIssues.add(issue)
  summary.issues.add(issue)
  if (issue.severity === 'warning') {
    summary.warningOccurrences += 1
    if (issue.row !== undefined) summary.warningRows.add(issue.row)
    for (const row of issue.relatedRows ?? []) summary.warningRows.add(row)
  }
}

function addIssue(
  context: TableAnalysisContext,
  summary: MutableTableSummary,
  issue: ImportIssue,
): void {
  collectIssue(context.globalIssues, summary, issue)
}

async function analyzeTableRows(
  context: TableAnalysisContext,
): Promise<{ readonly store: RecordStore; readonly summary: MutableTableSummary }> {
  const { workbook, table, schema, limits, batchSize, checkCancelled } = context
  const specs = table.columns.filter((spec) => schema.columnIndexByField.has(spec.field))
  const columns = specs.map((spec) => schema.columnIndexByField.get(spec.field) ?? 0)
  const store = new RecordStore(specs, true, MULTI_TABLE_CHUNK_BITS)
  const summary: MutableTableSummary = {
    tableId: table.id,
    sheetName: schema.sheetName,
    headerRow: schema.headerRowIndex + 1,
    rowsRead: 0,
    rowsAccepted: 0,
    rowsRejected: 0,
    rowsBlank: 0,
    warningRows: new Set(),
    warningOccurrences: 0,
    months: new Map(),
    issues: new IssueCollector(limits.maxIssueSamplesPerCode),
  }
  const normalized: (string | number | null)[] = new Array(specs.length).fill(null)
  const startDateIndex = fieldIndex(specs, 'startDate')
  const endDateIndex = fieldIndex(specs, 'endDate')
  const areaDescriptionIndex = fieldIndex(specs, 'profitCenterDescription')

  for await (const batch of workbook.readRows({
    sheetName: schema.sheetName,
    firstRowIndex: schema.headerRowIndex + 1,
    columns,
    batchSize,
  })) {
    checkCancelled()
    for (const [offset, row] of batch.rows.entries()) {
      const rowNumber = batch.firstRow + offset
      summary.rowsRead += 1
      if (row.some((cell) => cell !== null)) {
        context.totalRows.value += 1
        if (context.totalRows.value > limits.maxRows) {
          throw new ReaderLimitError('ROW_LIMIT_EXCEEDED', `Workbook exceeds ${limits.maxRows} non-empty data rows.`)
        }
      }

      let rowBlank = true
      let rowValid = true
      const missingFields: string[] = []
      const missingWarnings: { readonly field: string; readonly severity: NonNullable<ColumnSpec['missingValueSeverity']> }[] = []
      for (const [index, spec] of specs.entries()) {
        const result = normalizeCell(row[index] ?? null, spec.type, {
          dateSystem: batch.dateSystem,
          maxCellChars: limits.maxCellChars,
          strictNumericText: true,
          ...(spec.numericText === undefined ? {} : { numericText: spec.numericText }),
        })
        if (result.kind === 'blank') {
          normalized[index] = null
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
          addIssue(context, summary, {
            severity: 'row-error',
            code: result.code,
            message: `Invalid value in column "${spec.field}".`,
            table: table.id,
            sheet: schema.sheetName,
            row: rowNumber,
            column: spec.field,
          })
          normalized[index] = null
          continue
        }
        if (spec.allowedValues !== undefined && !spec.allowedValues.includes(String(result.value))) {
          rowValid = false
          addIssue(context, summary, {
            severity: 'row-error',
            code: 'UNKNOWN_CATEGORY',
            message: `Value in column "${spec.field}" is not configured.`,
            table: table.id,
            sheet: schema.sheetName,
            row: rowNumber,
            column: spec.field,
          })
          normalized[index] = null
          continue
        }
        normalized[index] = result.value
      }

      if (rowBlank) {
        summary.rowsBlank += 1
        continue
      }
      for (const missing of missingWarnings) {
        addIssue(context, summary, {
          severity: missing.severity,
          code: 'MISSING_VALUE',
          message: `Missing value in business-relevant column "${missing.field}".`,
          table: table.id,
          sheet: schema.sheetName,
          row: rowNumber,
          column: missing.field,
        })
      }
      if (areaDescriptionIndex >= 0) {
        const description = normalized[areaDescriptionIndex]
        if (typeof description === 'string' && extractProfitCenterCode(description) === null) {
          rowValid = false
          addIssue(context, summary, {
            severity: 'row-error',
            code: 'INVALID_TEXT',
            message: 'Area mapping description has no leading numeric key.',
            table: table.id,
            sheet: schema.sheetName,
            row: rowNumber,
            column: 'profitCenterDescription',
          })
        }
      }
      for (const field of missingFields) {
        addIssue(context, summary, {
          severity: 'row-error',
          code: 'MISSING_VALUE',
          message: `Missing required value in column "${field}".`,
          table: table.id,
          sheet: schema.sheetName,
          row: rowNumber,
          column: field,
        })
      }
      if (!rowValid || missingFields.length > 0) {
        summary.rowsRejected += 1
        continue
      }

      summary.rowsAccepted += 1
      store.append(normalized, rowNumber)
      if (startDateIndex >= 0 && endDateIndex >= 0) {
        const startDay = normalized[startDateIndex]
        const endDay = normalized[endDateIndex]
        if (typeof startDay === 'number' && typeof endDay === 'number') {
          const startMonth = epochDayToMonth(startDay)
          if (startMonth === epochDayToMonth(endDay)) {
            summary.months.set(startMonth, (summary.months.get(startMonth) ?? 0) + 1)
          }
        }
      } else if (startDateIndex >= 0 || endDateIndex >= 0) {
        const day = normalized[startDateIndex >= 0 ? startDateIndex : endDateIndex]
        if (typeof day === 'number') {
          const month = epochDayToMonth(day)
          summary.months.set(month, (summary.months.get(month) ?? 0) + 1)
        }
      } else {
        const dateIndex = fieldIndex(specs, 'date')
        const day = dateIndex < 0 ? null : normalized[dateIndex]
        if (typeof day === 'number') {
          const month = epochDayToMonth(day)
          summary.months.set(month, (summary.months.get(month) ?? 0) + 1)
        }
      }
    }
  }

  return { store, summary }
}

function *areaMappingRows(store: RecordStore, sheetName: string): IterableIterator<{ description: string; area: string; row: number; sheet: string }> {
  const descriptionColumn = store.columnIndex('profitCenterDescription')
  const areaColumn = store.columnIndex('area')
  if (descriptionColumn < 0 || areaColumn < 0) return
  for (let row = 0; row < store.length; row++) {
    const description = store.valueAt(descriptionColumn, row)
    const area = store.valueAt(areaColumn, row)
    const sourceRow = store.sourceRowAt(row)
    if (typeof description === 'string' && typeof area === 'string' && sourceRow !== null) {
      yield { description, area, row: sourceRow, sheet: sheetName }
    }
  }
}

function *projectMappingRows(
  store: RecordStore,
  sheetName: string,
): IterableIterator<{ projectName: string; category: string; row: number; sheet: string }> {
  const projectColumn = store.columnIndex('projectName')
  const categoryColumn = store.columnIndex('internalCategory')
  if (projectColumn < 0 || categoryColumn < 0) return
  for (let row = 0; row < store.length; row++) {
    const projectName = store.valueAt(projectColumn, row)
    const category = store.valueAt(categoryColumn, row)
    const sourceRow = store.sourceRowAt(row)
    if (typeof projectName === 'string' && typeof category === 'string' && sourceRow !== null) {
      yield { projectName, category, row: sourceRow, sheet: sheetName }
    }
  }
}

function *overviewIdentityRows(store: RecordStore, sheetName: string): IterableIterator<{ employeeId: string; startDate: number; endDate: number; row: number; sheet: string }> {
  const employeeColumn = store.columnIndex('employeeId')
  const startColumn = store.columnIndex('startDate')
  const endColumn = store.columnIndex('endDate')
  if (employeeColumn < 0 || startColumn < 0 || endColumn < 0) return
  for (let row = 0; row < store.length; row++) {
    const employeeId = store.valueAt(employeeColumn, row)
    const startDate = store.valueAt(startColumn, row)
    const endDate = store.valueAt(endColumn, row)
    const sourceRow = store.sourceRowAt(row)
    if (typeof employeeId === 'string' && typeof startDate === 'number' && typeof endDate === 'number' && sourceRow !== null) {
      yield { employeeId, startDate, endDate, row: sourceRow, sheet: sheetName }
    }
  }
}

export async function analyzeWorkbook(
  reader: SpreadsheetReader,
  input: SpreadsheetInput,
  contract: WorkbookContract,
  options: AnalyzeWorkbookOptions,
): Promise<WorkbookAnalysisResult> {
  const { limits, signal } = options
  const now = options.now ?? (() => performance.now())
  const batchSize = options.batchSize ?? 5000
  const started = now()
  const checkCancelled = (): void => {
    if (signal?.aborted === true) throw new ImportCancelledError()
  }

  checkCancelled()
  const opened = await reader.open(input, limits)
  if (!opened.ok) return { ok: false, issues: opened.issues, diagnostics: [] }
  const workbook = opened.workbook
  const globalIssues = new IssueCollector(limits.maxIssueSamplesPerCode)

  try {
    const probes: SheetProbe[] = []
    for (const sheetName of workbook.sheetNames) {
      checkCancelled()
      probes.push({ sheetName, rows: await workbook.probe(sheetName, limits.maxHeaderScanRows) })
    }

    const detection = detectWorkbookSchemas(probes, contract, limits.maxHeaderScanRows)
    if (!detection.ok) return { ok: false, issues: detection.issues, diagnostics: [] }

    const stores = new Map<string, RecordStore>()
    const summaries = new Map<string, MutableTableSummary>()
    const totalRows = { value: 0 }
    const normalizeStart = now()
    const parseAtStart = workbook.metrics().parseMs

    for (const table of contract.tables) {
      checkCancelled()
      const schema = detection.schemas.get(table.id)
      if (schema === undefined) continue
      const analyzed = await analyzeTableRows({
          workbook,
          table,
          schema,
          limits,
          batchSize,
          checkCancelled,
          globalIssues,
          totalRows,
        })
      if (table.required && analyzed.summary.rowsAccepted + analyzed.summary.rowsRejected === 0) {
        const issue: ImportIssue = {
          severity: 'fatal',
          code: 'EMPTY_REQUIRED_TABLE',
          message: `Required logical table "${table.id}" contains no records.`,
          table: table.id,
          sheet: schema.sheetName,
        }
        globalIssues.add(issue)
        return { ok: false, issues: globalIssues.sampleIssues(), diagnostics: globalIssues.summary() }
      }
      stores.set(table.id, analyzed.store)
      summaries.set(table.id, analyzed.summary)
    }

    for (const table of contract.tables) {
      const store = stores.get(table.id)
      const summary = summaries.get(table.id)
      if (store === undefined || summary === undefined) continue

      const fields = new Set(table.columns.map((column) => column.field))
      let validationIssues: readonly ImportIssue[] = []
      if (fields.has('profitCenterDescription') && fields.has('area')) {
        validationIssues = validateAreaMappings(areaMappingRows(store, summary.sheetName), table.id)
      } else if (fields.has('projectName') && fields.has('internalCategory')) {
        const categorySpec = table.columns.find((column) => column.field === 'internalCategory')
        const normalization = table.projectNameNormalization ?? { caseSensitive: false, collapseWhitespace: true }
        validationIssues = validateProjectMappings(
          projectMappingRows(store, summary.sheetName),
          normalization,
          categorySpec?.allowedValues,
          table.id,
        )
      } else if (fields.has('employeeId') && fields.has('startDate') && fields.has('endDate')) {
        const duplicates = validateOverviewDuplicates(overviewIdentityRows(store, summary.sheetName), undefined, table.id)
        if (!duplicates.ok) validationIssues = [duplicates.issue]
        else validationIssues = duplicates.issues
      }
      for (const issue of validationIssues) {
        const attributedIssue = { ...issue, fileName: input.name }
        collectIssue(globalIssues, summary, attributedIssue)
      }
    }

    const diagnostics = globalIssues.summary()
    const issues = globalIssues.sampleIssues()
    if (globalIssues.hasBlockingIssues()) {
      return { ok: false, issues, diagnostics }
    }

    const parseMs = workbook.metrics().parseMs
    const end = now()
    return {
      ok: true,
      stores,
      summary: {
        fileName: input.name,
        format: workbook.format,
        tables: [...summaries.values()].map((summary) => ({
          tableId: summary.tableId,
          sheetName: summary.sheetName,
          headerRow: summary.headerRow,
          rowsRead: summary.rowsRead,
          rowsAccepted: summary.rowsAccepted,
          rowsRejected: summary.rowsRejected,
          rowsBlank: summary.rowsBlank,
          recordsRead: summary.rowsRead - summary.rowsBlank,
          recordsRetained: summary.rowsAccepted,
          recordsRejected: summary.rowsRejected,
          recordsWithWarnings: summary.warningRows.size,
          warningOccurrences: summary.warningOccurrences,
          months: summary.months,
          issues: summary.issues.summary(),
        })),
        issues: diagnostics,
        timings: {
          parseMs,
          normalizeMs: Math.max(0, end - normalizeStart - (parseMs - parseAtStart)),
          totalMs: end - started,
        },
      },
    }
  } catch (error) {
    if (error instanceof ReaderLimitError) {
      const issue: ImportIssue = { severity: 'fatal', code: error.code, message: error.message }
      globalIssues.add(issue)
      return { ok: false, issues: globalIssues.sampleIssues(), diagnostics: globalIssues.summary() }
    }
    if (error instanceof RangeError) {
      const issue: ImportIssue = {
        severity: 'fatal',
        code: 'RESOURCE_EXHAUSTED',
        message: 'The file exceeds the memory available for processing.',
      }
      globalIssues.add(issue)
      return { ok: false, issues: globalIssues.sampleIssues(), diagnostics: globalIssues.summary() }
    }
    throw error
  } finally {
    workbook.close()
  }
}
