import {
  ReaderLimitError,
  type OpenResult,
  type OpenWorkbook,
  type ReadRowsRequest,
  type ReaderMetrics,
  type RowBatch,
  type SpreadsheetInput,
  type SpreadsheetReader,
} from '../../application/ports/spreadsheetReader.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import type { CellValue, DateSystem, ImportIssue, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'
import { mapReadError } from './errorMapper.ts'
import { sniffContainer, supportedExtension } from './sniff.ts'
import { ByteBudget, readZipDirectory, streamEntry, type ZipEntry } from './zipArchive.ts'
import { inspectZip } from './zipInspector.ts'
import { pumpXml, runXml, type XmlExpectation, type XmlHandlers } from './xmlStream.ts'

export interface OoxmlStreamConfig {
  // The shared-string table is the one structure that cannot be streamed away; these bound it.
  readonly maxSharedStrings: number
  readonly maxSharedStringChars: number
}

export const DEFAULT_OOXML_STREAM_CONFIG: OoxmlStreamConfig = {
  maxSharedStrings: 10_000_000,
  maxSharedStringChars: 256 * 1024 * 1024,
}

const MAX_EXCEL_ROWS = 1_048_576
const MAX_EXCEL_COLUMNS = 16_384
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/
const CELL_TYPES = new Set(['n', 's', 'str', 'inlineStr', 'b', 'e', 'd'])

const corrupt = (message: string): ReaderLimitError => new ReaderLimitError('CORRUPT_FILE', message)

const SPREADSHEET_NS = [
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
] as const
const DOCUMENT_REL_NS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
] as const
const PACKAGE_REL_NS = ['http://schemas.openxmlformats.org/package/2006/relationships'] as const
const CONTENT_TYPES_NS = ['http://schemas.openxmlformats.org/package/2006/content-types'] as const

const expectWorkbook: XmlExpectation = { root: 'workbook', namespaces: SPREADSHEET_NS }
const expectWorksheet: XmlExpectation = { root: 'worksheet', namespaces: SPREADSHEET_NS }
const expectSharedStrings: XmlExpectation = { root: 'sst', namespaces: SPREADSHEET_NS }
const expectRelationships: XmlExpectation = { root: 'Relationships', namespaces: PACKAGE_REL_NS }
const expectContentTypes: XmlExpectation = { root: 'Types', namespaces: CONTENT_TYPES_NS }

const relationshipType = (kind: string): readonly string[] => DOCUMENT_REL_NS.map((ns) => `${ns}/${kind}`)
const OFFICE_DOCUMENT = relationshipType('officeDocument')
const WORKSHEET = relationshipType('worksheet')
const SHARED_STRINGS = relationshipType('sharedStrings')
// Sheets that carry no tabular data; they are skipped, never read.
const NON_TABULAR = [...relationshipType('chartsheet'), ...relationshipType('dialogsheet'), ...relationshipType('xlMacrosheet')]

const WORKBOOK_CONTENT_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
])
const WORKSHEET_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
const SHARED_STRINGS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml'

const fatal = (code: ImportIssue['code'], message: string): OpenResult => ({
  ok: false,
  issues: [{ severity: 'fatal', code, message }],
})

function toReaderError(error: unknown): ReaderLimitError {
  if (error instanceof ReaderLimitError) return error
  const issue = mapReadError(error)
  return new ReaderLimitError(issue.code, issue.message)
}

// Thrown by the probe handlers to stop reading once enough rows were collected.
class StopReading extends Error {}

function containsUtf16(bytes: Uint8Array, text: string): boolean {
  const first = text.charCodeAt(0)
  outer: for (let i = 0; i + text.length * 2 <= bytes.length; i++) {
    if (bytes[i] !== first) continue
    for (let k = 1; k < text.length; k++) {
      if (bytes[i + k * 2] !== text.charCodeAt(k) || bytes[i + k * 2 + 1] !== 0) continue outer
    }
    return true
  }
  return false
}

function resolvePart(baseDirectory: string, target: string): string {
  const parts = target.startsWith('/') ? [] : baseDirectory === '' ? [] : baseDirectory.split('/')
  for (const segment of target.replace(/^\//, '').split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (parts.pop() === undefined) throw corrupt('A relationship target escapes the package root.')
    } else {
      parts.push(segment)
    }
  }
  return parts.join('/')
}

const directoryOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))

interface Relationship {
  readonly type: string
  readonly target: string
}

// Returns a lookup from part path to its declared content type (override first, then extension default).
async function readContentTypes(read: (path: string) => AsyncGenerator<Uint8Array>): Promise<(path: string) => string> {
  const overrides = new Map<string, string>()
  const defaults = new Map<string, string>()
  await runXml(read('[Content_Types].xml'), expectContentTypes, {
    open(name, attributes) {
      const type = attributes['ContentType']
      if (name === 'Override') {
        const part = attributes['PartName']
        if (part === undefined || type === undefined) throw corrupt('A content-type override is incomplete.')
        overrides.set(part.replace(/^\//, ''), type)
      } else if (name === 'Default') {
        const extension = attributes['Extension']
        if (extension === undefined || type === undefined) throw corrupt('A content-type default is incomplete.')
        defaults.set(extension.toLowerCase(), type)
      }
    },
  })
  return (path) => overrides.get(path) ?? defaults.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase()) ?? ''
}

function relationshipHandlers(into: Map<string, Relationship>): XmlHandlers {
  return {
    open(name, attributes) {
      if (name !== 'Relationship') return
      const id = attributes['Id']
      const type = attributes['Type']
      const target = attributes['Target']
      if (id === undefined || type === undefined || target === undefined) throw corrupt('A relationship is incomplete.')
      if (attributes['TargetMode'] === 'External') throw corrupt('External relationship targets are not allowed.')
      if (into.has(id)) throw corrupt('Duplicate relationship identifier.')
      into.set(id, { type, target })
    },
  }
}

function columnIndex(reference: string): { column: number; row: number } {
  let column = 0
  let i = 0
  for (; i < reference.length; i++) {
    const code = reference.charCodeAt(i)
    if (code < 65 || code > 90) break
    column = column * 26 + (code - 64)
  }
  const digits = reference.slice(i)
  if (i === 0 || i > 3 || !/^\d{1,7}$/.test(digits)) throw corrupt('A cell reference is invalid.')
  return { column: column - 1, row: Number(digits) }
}

interface SheetHandlerOptions {
  // Column index -> output slot. null collects every column (header probing).
  readonly slots: ReadonlyMap<number, number> | null
  readonly sharedStrings: readonly string[]
  readonly limits: ImportLimits
  onRow(rowIndex: number, values: CellValue[]): void
}

function sheetHandlers(options: SheetHandlerOptions): XmlHandlers {
  const { slots, sharedStrings, limits } = options
  const cap = limits.maxCellChars + 1
  const slotCount = slots === null ? 0 : slots.size
  let previousRow = 0
  let rowNumber = 0
  let values: CellValue[] = []
  let rowHasValue = false
  let valueRows = 0
  let previousColumn = -1
  let column = -1
  let cellType = 'n'
  let wanted = false
  let inValue = false
  let inInline = false
  let inText = false
  let phonetic = 0
  let valueText = ''
  let inlineText = ''

  const finishCell = (): void => {
    if (!wanted) return
    let value: CellValue
    switch (cellType) {
      case 'n': {
        const text = valueText.trim()
        if (text === '') value = null
        else if (NUMBER.test(text)) value = Number(text)
        else throw corrupt('A numeric cell has an invalid value.')
        break
      }
      case 's': {
        const text = valueText.trim()
        if (text === '') value = null
        else {
          const index = /^\d{1,10}$/.test(text) ? Number(text) : -1
          const resolved = index >= 0 ? sharedStrings[index] : undefined
          if (resolved === undefined) throw corrupt('A cell references a missing shared string.')
          value = resolved
        }
        break
      }
      case 'str':
        value = valueText
        break
      case 'inlineStr':
        value = inlineText
        break
      case 'b': {
        const text = valueText.trim()
        if (text === '') value = null
        else if (text === '1' || text === 'true') value = true
        else if (text === '0' || text === 'false') value = false
        else throw corrupt('A boolean cell has an invalid value.')
        break
      }
      case 'e':
        value = { error: valueText }
        break
      default:
        value = valueText === '' ? null : valueText
    }
    if (value === null) return
    if (column >= limits.maxColumns) {
      throw new ReaderLimitError('COLUMN_LIMIT_EXCEEDED', `Worksheet has more than ${limits.maxColumns} columns.`)
    }
    rowHasValue = true
    if (slots === null) {
      while (values.length < column) values.push(null)
      values[column] = value
    } else {
      const slot = slots.get(column)
      if (slot !== undefined) values[slot] = value
    }
  }

  const append = (current: string, text: string): string => (current.length >= cap ? current : (current + text).slice(0, cap))

  return {
    open(name, attributes) {
      switch (name) {
        case 'row': {
          const declared = attributes['r']
          const number = declared === undefined ? previousRow + 1 : /^\d{1,7}$/.test(declared) ? Number(declared) : 0
          if (number < 1 || number > MAX_EXCEL_ROWS) throw corrupt('A row number is invalid.')
          if (number <= previousRow) throw corrupt('Rows are duplicated or out of order.')
          rowNumber = number
          previousColumn = -1
          rowHasValue = false
          values = slots === null ? [] : new Array<CellValue>(slotCount).fill(null)
          break
        }
        case 'c': {
          const reference = attributes['r']
          if (reference === undefined) column = previousColumn + 1
          else {
            const parsed = columnIndex(reference)
            if (parsed.row !== rowNumber) throw corrupt('A cell reference does not match its row.')
            column = parsed.column
          }
          if (column <= previousColumn || column >= MAX_EXCEL_COLUMNS) throw corrupt('Cells are duplicated or out of order.')
          previousColumn = column
          cellType = attributes['t'] ?? 'n'
          if (!CELL_TYPES.has(cellType)) throw new ReaderLimitError('UNSUPPORTED_FORMAT', 'A cell has an unsupported type.')
          wanted = slots === null || slots.has(column)
          valueText = ''
          inlineText = ''
          break
        }
        case 'v':
          inValue = wanted
          break
        case 'is':
          inInline = wanted
          break
        case 't':
          inText = inInline && phonetic === 0
          break
        case 'rPh':
          phonetic += 1
          break
        default:
      }
    },
    close(name) {
      switch (name) {
        case 'v':
          inValue = false
          break
        case 't':
          inText = false
          break
        case 'is':
          inInline = false
          break
        case 'rPh':
          phonetic -= 1
          break
        case 'c':
          finishCell()
          wanted = false
          break
        case 'row':
          previousRow = rowNumber
          if (rowHasValue) {
            valueRows += 1
            if (valueRows > limits.maxRows) {
              throw new ReaderLimitError('ROW_LIMIT_EXCEEDED', `Worksheet exceeds ${limits.maxRows} rows.`)
            }
          }
          options.onRow(rowNumber - 1, values)
          break
        default:
      }
    },
    text(text) {
      if (inValue) valueText = append(valueText, text)
      else if (inText) inlineText = append(inlineText, text)
    },
  }
}

function sharedStringHandlers(
  into: string[],
  config: OoxmlStreamConfig,
  maxCellChars: number,
): XmlHandlers {
  let inItem = false
  let inText = false
  let phonetic = 0
  let current = ''
  let chars = 0
  return {
    open(name) {
      if (name === 'si') {
        inItem = true
        current = ''
      } else if (name === 't') inText = inItem && phonetic === 0
      else if (name === 'rPh') phonetic += 1
    },
    close(name) {
      if (name === 't') inText = false
      else if (name === 'rPh') phonetic -= 1
      else if (name === 'si') {
        inItem = false
        chars += current.length
        if (into.length >= config.maxSharedStrings || chars > config.maxSharedStringChars) {
          throw new ReaderLimitError('RESOURCE_EXHAUSTED', 'The shared-string table exceeds the supported size.')
        }
        into.push(current)
      }
    },
    text(text) {
      if (inText && current.length <= maxCellChars) current = (current + text).slice(0, maxCellChars + 1)
    },
  }
}

interface SheetPart {
  readonly name: string
  readonly entry: ZipEntry
}

class OoxmlWorkbook implements OpenWorkbook {
  readonly format: SpreadsheetFormat
  readonly sheetNames: readonly string[]
  private bytes: Uint8Array | undefined
  private readonly sheets: ReadonlyMap<string, SheetPart>
  private readonly sharedStringsEntry: ZipEntry | undefined
  private readonly dateSystem: DateSystem
  private readonly limits: ImportLimits
  private readonly config: OoxmlStreamConfig
  private readonly byteBudget: ByteBudget
  private sharedStrings: string[] | undefined
  private parseMs = 0

  constructor(init: {
    format: SpreadsheetFormat
    bytes: Uint8Array
    sheets: ReadonlyMap<string, SheetPart>
    sharedStringsEntry: ZipEntry | undefined
    dateSystem: DateSystem
    limits: ImportLimits
    config: OoxmlStreamConfig
    byteBudget: ByteBudget
  }) {
    this.format = init.format
    this.bytes = init.bytes
    this.sheets = init.sheets
    this.sheetNames = [...init.sheets.keys()]
    this.sharedStringsEntry = init.sharedStringsEntry
    this.dateSystem = init.dateSystem
    this.limits = init.limits
    this.config = init.config
    this.byteBudget = init.byteBudget
  }

  private source(entry: ZipEntry): AsyncGenerator<Uint8Array> {
    if (this.bytes === undefined) throw new Error('Workbook is closed.')
    return streamEntry(this.bytes, entry, this.limits, this.byteBudget)
  }

  private async timed<T>(step: () => Promise<T>): Promise<T> {
    const start = performance.now()
    try {
      return await step()
    } finally {
      this.parseMs += performance.now() - start
    }
  }

  private async loadSharedStrings(): Promise<string[]> {
    if (this.sharedStrings !== undefined) return this.sharedStrings
    const strings: string[] = []
    if (this.sharedStringsEntry !== undefined) {
      const entry = this.sharedStringsEntry
      await this.timed(() => runXml(this.source(entry), expectSharedStrings, sharedStringHandlers(strings, this.config, this.limits.maxCellChars)))
    }
    this.sharedStrings = strings
    return strings
  }

  private sheetPart(name: string): SheetPart {
    const part = this.sheets.get(name)
    if (part === undefined) throw corrupt('The requested worksheet does not exist.')
    return part
  }

  async probe(sheetName: string, maxRows: number): Promise<readonly (readonly CellValue[])[]> {
    try {
      const part = this.sheetPart(sheetName)
      const sharedStrings = await this.loadSharedStrings()
      const rows: CellValue[][] = []
      const handlers = sheetHandlers({
        slots: null,
        sharedStrings,
        limits: this.limits,
        onRow: (rowIndex, values) => {
          if (rowIndex >= maxRows) throw new StopReading()
          while (rows.length < rowIndex) rows.push([])
          rows.push(values)
        },
      })
      try {
        await this.timed(() => runXml(this.source(part.entry), expectWorksheet, handlers))
      } catch (error) {
        if (!(error instanceof StopReading)) throw error
      }
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
      for (const row of rows) while (row.length < width) row.push(null)
      return rows
    } catch (error) {
      throw toReaderError(error)
    }
  }

  async *readRows(request: ReadRowsRequest): AsyncGenerator<RowBatch> {
    let pump: AsyncGenerator<void> | undefined
    try {
      const part = this.sheetPart(request.sheetName)
      const sharedStrings = await this.loadSharedStrings()
      const slots = new Map(request.columns.map((column, slot) => [column, slot] as const))
      const blank: readonly CellValue[] = new Array<CellValue>(request.columns.length).fill(null)
      const ready: RowBatch[] = []
      let rows: (readonly CellValue[])[] = []
      let batchStart = request.firstRowIndex
      let next = request.firstRowIndex

      const push = (row: readonly CellValue[]): void => {
        if (rows.length === 0) batchStart = next
        rows.push(row)
        next += 1
        if (rows.length >= request.batchSize) flush()
      }
      const flush = (): void => {
        if (rows.length === 0) return
        ready.push({ firstRow: batchStart + 1, dateSystem: this.dateSystem, rows })
        rows = []
      }

      const handlers = sheetHandlers({
        slots,
        sharedStrings,
        limits: this.limits,
        onRow: (rowIndex, values) => {
          if (rowIndex < request.firstRowIndex) return
          while (next < rowIndex) push(blank)
          push(values)
        },
      })

      pump = pumpXml(this.source(part.entry), expectWorksheet, handlers)
      for (;;) {
        const start = performance.now()
        const step = await pump.next()
        this.parseMs += performance.now() - start
        if (step.done === true) break
        while (ready.length > 0) yield ready.shift() as RowBatch
      }
      flush()
      while (ready.length > 0) yield ready.shift() as RowBatch
    } catch (error) {
      throw toReaderError(error)
    } finally {
      await pump?.return(undefined)
    }
  }

  metrics(): ReaderMetrics {
    return { parseMs: this.parseMs }
  }

  close(): void {
    this.bytes = undefined
    this.sharedStrings = undefined
  }
}

// Experimental incremental reader for OOXML packages. It identifies the format from magic bytes
// (the extension only has to be .xls or .xlsx), never evaluates formulas, ignores declared worksheet
// dimensions, and reads only the requested worksheet and columns.
export class OoxmlStreamReader implements SpreadsheetReader {
  private readonly config: OoxmlStreamConfig

  constructor(config: OoxmlStreamConfig = DEFAULT_OOXML_STREAM_CONFIG) {
    this.config = config
  }

  async open(input: SpreadsheetInput, limits: ImportLimits): Promise<OpenResult> {
    if (input.size === 0) return fatal('EMPTY_FILE', 'The file is empty.')
    if (input.size > limits.maxFileBytes) return fatal('FILE_TOO_LARGE', 'The file exceeds the size limit.')
    const extension = supportedExtension(input.name)
    if (extension === null) return fatal('UNSUPPORTED_EXTENSION', 'Only .xls and .xlsx files are supported.')

    try {
      const bytes = new Uint8Array(await input.read())
      if (bytes.length === 0) return fatal('EMPTY_FILE', 'The file is empty.')
      const container = sniffContainer(bytes)
      if (container === null) return fatal('UNSUPPORTED_FORMAT', 'The file content is not an Excel workbook.')
      if (container === 'cfb') {
        return containsUtf16(bytes, 'EncryptedPackage')
          ? fatal('PASSWORD_PROTECTED', 'The file is password-protected or encrypted.')
          : fatal('UNSUPPORTED_FORMAT', 'Legacy binary (BIFF) workbooks are not supported by this reader.')
      }

      inspectZip(bytes, limits)
      const entries = readZipDirectory(bytes)
      const byteBudget = new ByteBudget(limits.maxTotalUncompressedBytes)
      const workbook = await this.openPackage(bytes, entries, limits, byteBudget, extension === 'xlsx' ? 'xlsx' : 'xls-ooxml')
      return { ok: true, workbook }
    } catch (error) {
      return { ok: false, issues: [mapReadError(error)] }
    }
  }

  private async openPackage(
    bytes: Uint8Array,
    entries: ReadonlyMap<string, ZipEntry>,
    limits: ImportLimits,
    byteBudget: ByteBudget,
    format: SpreadsheetFormat,
  ): Promise<OoxmlWorkbook> {
    const read = (path: string): AsyncGenerator<Uint8Array> => {
      const entry = entries.get(path)
      if (entry === undefined) throw corrupt('A required package part is missing.')
      return streamEntry(bytes, entry, limits, byteBudget)
    }

    const contentTypes = await readContentTypes(read)

    const packageRelationships = new Map<string, Relationship>()
    await runXml(read('_rels/.rels'), expectRelationships, relationshipHandlers(packageRelationships))
    const officeDocuments = [...packageRelationships.values()].filter((r) => OFFICE_DOCUMENT.includes(r.type))
    if (officeDocuments.length !== 1) throw corrupt('The package has no unique workbook part.')
    const workbookPath = resolvePart('', (officeDocuments[0] as Relationship).target)
    const workbookDirectory = directoryOf(workbookPath)
    if (!WORKBOOK_CONTENT_TYPES.has(contentTypes(workbookPath))) {
      throw new ReaderLimitError('UNSUPPORTED_FORMAT', 'The main part is not a SpreadsheetML workbook.')
    }

    const declared: { name: string; relationshipId: string }[] = []
    let date1904 = false
    await runXml(read(workbookPath), expectWorkbook, {
      open(name, attributes) {
        if (name === 'workbookPr') {
          const flag = attributes['date1904']
          date1904 = flag === '1' || flag === 'true'
        } else if (name === 'sheet') {
          const sheetName = attributes['name']
          const id = DOCUMENT_REL_NS.map((ns) => attributes[`{${ns}}id`]).find((value) => value !== undefined)
          if (sheetName === undefined || id === undefined) throw corrupt('A sheet declaration is incomplete.')
          declared.push({ name: sheetName, relationshipId: id })
        }
      },
    })

    const relsPath = `${workbookDirectory === '' ? '' : `${workbookDirectory}/`}_rels/${workbookPath.slice(workbookDirectory === '' ? 0 : workbookDirectory.length + 1)}.rels`
    const relationships = new Map<string, Relationship>()
    await runXml(read(relsPath), expectRelationships, relationshipHandlers(relationships))

    const sheets = new Map<string, SheetPart>()
    for (const sheet of declared) {
      const relationship = relationships.get(sheet.relationshipId)
      if (relationship === undefined) throw corrupt('A sheet references a missing relationship.')
      if (sheets.has(sheet.name)) throw corrupt('The workbook has duplicate sheet names.')
      if (NON_TABULAR.includes(relationship.type)) continue
      if (!WORKSHEET.includes(relationship.type)) throw corrupt('A sheet uses an unexpected relationship type.')
      const path = resolvePart(workbookDirectory, relationship.target)
      const entry = entries.get(path)
      if (entry === undefined) throw corrupt('A worksheet part referenced by the workbook is missing.')
      if (contentTypes(path) !== WORKSHEET_CONTENT_TYPE) throw corrupt('A worksheet part has an unexpected content type.')
      sheets.set(sheet.name, { name: sheet.name, entry })
    }
    if (sheets.size === 0) throw new ReaderLimitError('NO_SHEETS', 'The workbook has no worksheets.')
    if (sheets.size > limits.maxSheets) throw new ReaderLimitError('TOO_MANY_SHEETS', `The workbook has ${sheets.size} worksheets.`)

    const shared = [...relationships.values()].find((r) => SHARED_STRINGS.includes(r.type))
    const sharedPath = shared === undefined ? undefined : resolvePart(workbookDirectory, shared.target)
    const sharedStringsEntry = sharedPath === undefined ? undefined : entries.get(sharedPath)
    if (sharedPath !== undefined) {
      if (sharedStringsEntry === undefined) throw corrupt('The shared-string part is missing.')
      if (contentTypes(sharedPath) !== SHARED_STRINGS_CONTENT_TYPE) throw corrupt('The shared-string part has an unexpected content type.')
    }

    return new OoxmlWorkbook({
      format,
      bytes,
      sheets,
      sharedStringsEntry,
      dateSystem: date1904 ? '1904' : '1900',
      limits,
      config: this.config,
      byteBudget,
    })
  }
}
