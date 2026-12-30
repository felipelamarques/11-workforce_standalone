import type {
  OpenResult,
  SpreadsheetInput,
  SpreadsheetReader,
} from '../../application/ports/spreadsheetReader.ts'
import type { ImportLimits } from '../../domain/spreadsheet/limits.ts'
import { OoxmlStreamReader } from './ooxmlStreamReader.ts'
import { SheetJsReader, type SheetJsReaderConfig } from './sheetJsReader.ts'
import { sniffContainer, supportedExtension } from './sniff.ts'

export type ReaderEngine = 'sheetjs' | 'ooxml-stream'
// "auto" routes by file signature; the other values are explicit, user-controlled choices.
export type EngineSelection = 'auto' | ReaderEngine

// Routes a workbook to a reader from its magic bytes: ZIP packages go to the OOXML stream
// reader, OLE2/CFB containers (legacy BIFF) go to SheetJS. There is deliberately no fallback:
// when the selected reader rejects a file (corruption, CRC, malformed XML, security or
// resource limits) the rejection is final. Using another engine is an explicit selection.
export class RoutingSpreadsheetReader implements SpreadsheetReader {
  private readonly ooxml = new OoxmlStreamReader()
  private readonly sheetJs: SheetJsReader
  private readonly selection: EngineSelection
  private chosen: ReaderEngine | undefined

  constructor(selection: EngineSelection = 'auto', sheetJsConfig?: SheetJsReaderConfig) {
    this.selection = selection
    this.sheetJs = new SheetJsReader(sheetJsConfig)
  }

  // Engine used by the most recent open() call, if one was selected.
  get engine(): ReaderEngine | undefined {
    return this.chosen
  }

  async open(input: SpreadsheetInput, limits: ImportLimits): Promise<OpenResult> {
    this.chosen = undefined
    if (this.selection !== 'auto') return this.use(this.selection, input, limits)

    // Cheap rejections (empty, oversized, wrong extension) never read the file.
    if (input.size === 0 || input.size > limits.maxFileBytes || supportedExtension(input.name) === null) {
      return this.ooxml.open(input, limits)
    }
    const buffer = await input.read()
    const container = sniffContainer(new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength)))
    const replay: SpreadsheetInput = { name: input.name, size: buffer.byteLength, read: () => Promise.resolve(buffer) }
    return this.use(container === 'cfb' ? 'sheetjs' : 'ooxml-stream', replay, limits)
  }

  private use(engine: ReaderEngine, input: SpreadsheetInput, limits: ImportLimits): Promise<OpenResult> {
    this.chosen = engine
    return (engine === 'sheetjs' ? this.sheetJs : this.ooxml).open(input, limits)
  }
}
