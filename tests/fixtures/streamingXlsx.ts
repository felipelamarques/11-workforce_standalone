import { createWriteStream, type WriteStream } from 'node:fs'
import { crc32, createDeflateRaw, deflateRawSync } from 'node:zlib'
import {
  employeeId,
  fillerWord,
  headerRow,
  projectName,
  projectType,
  syntheticRow,
  type SyntheticSpec,
} from './syntheticData.ts'

// Node-only streaming XLSX writer. SheetJS cannot write workbooks of benchmark
// size, so this produces a valid OOXML package (shared strings, deflate, data
// descriptors) without holding the sheet in memory. Output goes to the OS temp dir.

const columnLetters = (index: number): string => {
  let n = index
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

const xmlEscape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

interface Entry {
  name: string
  crc: number
  compressed: number
  uncompressed: number
  offset: number
}

class ZipSink {
  private readonly stream: WriteStream
  private readonly entries: Entry[] = []
  offset = 0

  constructor(path: string) {
    this.stream = createWriteStream(path)
  }

  async write(buffer: Uint8Array): Promise<void> {
    this.offset += buffer.length
    if (!this.stream.write(buffer)) await new Promise<void>((resolve) => this.stream.once('drain', resolve))
  }

  async addBuffer(name: string, content: Uint8Array): Promise<void> {
    const deflated = deflateRawSync(content)
    const entry: Entry = { name, crc: crc32(content), compressed: deflated.length, uncompressed: content.length, offset: this.offset }
    await this.write(this.localHeader(name, entry, false))
    await this.write(deflated)
    this.entries.push(entry)
  }

  // Streams parts produced by an async generator through one deflate stream.
  async addStream(name: string, parts: AsyncIterable<string>): Promise<void> {
    const entry: Entry = { name, crc: 0, compressed: 0, uncompressed: 0, offset: this.offset }
    await this.write(this.localHeader(name, entry, true))
    const deflate = createDeflateRaw()
    const pending: Promise<void>[] = []
    deflate.on('data', (chunk: Buffer) => {
      entry.compressed += chunk.length
      pending.push(this.write(chunk))
    })
    const finished = new Promise<void>((resolve, reject) => {
      deflate.on('end', resolve)
      deflate.on('error', reject)
    })
    let crc = 0
    for await (const text of parts) {
      const bytes = Buffer.from(text, 'utf8')
      crc = crc32(bytes, crc)
      entry.uncompressed += bytes.length
      if (!deflate.write(bytes)) await new Promise<void>((resolve) => deflate.once('drain', resolve))
    }
    deflate.end()
    await finished
    await Promise.all(pending)
    entry.crc = crc
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50, 0)
    descriptor.writeUInt32LE(entry.crc, 4)
    descriptor.writeUInt32LE(entry.compressed, 8)
    descriptor.writeUInt32LE(entry.uncompressed, 12)
    await this.write(descriptor)
    this.entries.push(entry)
  }

  async finish(): Promise<void> {
    const start = this.offset
    for (const entry of this.entries) await this.write(this.centralHeader(entry))
    const size = this.offset - start
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(this.entries.length, 8)
    end.writeUInt16LE(this.entries.length, 10)
    end.writeUInt32LE(size, 12)
    end.writeUInt32LE(start, 16)
    await this.write(end)
    await new Promise<void>((resolve, reject) => {
      this.stream.once('error', reject)
      this.stream.end(resolve)
    })
  }

  private localHeader(name: string, entry: Entry, descriptor: boolean): Buffer {
    const nameBytes = Buffer.from(name)
    const header = Buffer.alloc(30 + nameBytes.length)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(descriptor ? 0x0008 : 0, 6)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(descriptor ? 0 : entry.crc, 14)
    header.writeUInt32LE(descriptor ? 0 : entry.compressed, 18)
    header.writeUInt32LE(descriptor ? 0 : entry.uncompressed, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(header, 30)
    return header
  }

  private centralHeader(entry: Entry): Buffer {
    const nameBytes = Buffer.from(entry.name)
    const header = Buffer.alloc(46 + nameBytes.length)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(8, 10)
    header.writeUInt32LE(entry.crc, 16)
    header.writeUInt32LE(entry.compressed, 20)
    header.writeUInt32LE(entry.uncompressed, 24)
    header.writeUInt16LE(nameBytes.length, 28)
    header.writeUInt32LE(entry.offset, 42)
    nameBytes.copy(header, 46)
    return header
  }
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

export interface StreamedWorkbookInfo {
  readonly path: string
  readonly rows: number
  readonly columns: number
}

export async function writeStreamingXlsx(
  path: string,
  spec: SyntheticSpec,
  options: { sheetName?: string; extraSheets?: readonly string[] } = {},
): Promise<StreamedWorkbookInfo> {
  const sheetName = options.sheetName ?? 'Data'
  const header = headerRow(spec)

  // Shared string table: headers, then every pool the generator can emit.
  const strings: string[] = [...header]
  const index = new Map<string, number>(strings.map((text, i) => [text, i]))
  const intern = (text: string): number => {
    const found = index.get(text)
    if (found !== undefined) return found
    index.set(text, strings.length)
    strings.push(text)
    return strings.length - 1
  }
  for (let i = 0; i < spec.employees; i++) intern(employeeId(i))
  for (let i = 0; i < spec.projects; i++) {
    intern(projectName(i))
    intern(projectType(i))
  }
  for (let i = 0; i < 50; i++) intern(fillerWord(i))

  const sink = new ZipSink(path)
  const sheetNames = [sheetName, ...(options.extraSheets ?? [])]
  const sheetFiles = sheetNames.map((_, i) => `xl/worksheets/sheet${i + 1}.xml`)

  await sink.addBuffer(
    '[Content_Types].xml',
    Buffer.from(
      `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetFiles
        .map((f) => `<Override PartName="/${f}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join('')}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    ),
  )
  await sink.addBuffer(
    '_rels/.rels',
    Buffer.from(
      `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
  )
  await sink.addBuffer(
    'xl/workbook.xml',
    Buffer.from(
      `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNames
        .map((n, i) => `<sheet name="${xmlEscape(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    ),
  )
  await sink.addBuffer(
    'xl/_rels/workbook.xml.rels',
    Buffer.from(
      `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetFiles
        .map((f, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${f.slice(3)}"/>`)
        .join('')}<Relationship Id="rId${sheetFiles.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    ),
  )
  await sink.addBuffer(
    'xl/sharedStrings.xml',
    Buffer.from(
      `${XML_HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
        .map((s) => `<si><t>${xmlEscape(s)}</t></si>`)
        .join('')}</sst>`,
    ),
  )

  const letters = Array.from({ length: spec.columns }, (_, i) => columnLetters(i))
  const lastRow = spec.rows + 1

  async function* mainSheet(): AsyncGenerator<string> {
    yield `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${letters[spec.columns - 1]}${lastRow}"/><sheetData>`
    yield `<row r="1">${header.map((h, c) => `<c r="${letters[c]}1" t="s"><v>${index.get(h)}</v></c>`).join('')}</row>`
    let buffer = ''
    for (let r = 0; r < spec.rows; r++) {
      const row = syntheticRow(spec, r)
      const rowNumber = r + 2
      let xml = `<row r="${rowNumber}">`
      xml += `<c r="A${rowNumber}"><v>${row.serial}</v></c>`
      xml += `<c r="B${rowNumber}" t="s"><v>${index.get(employeeId(row.employee))}</v></c>`
      xml += `<c r="C${rowNumber}"><v>${row.hours}</v></c>`
      let c = 3
      if (spec.kind === 'allocation') {
        xml += `<c r="D${rowNumber}" t="s"><v>${index.get(projectName(row.project))}</v></c>`
        xml += `<c r="E${rowNumber}" t="s"><v>${index.get(projectType(row.project))}</v></c>`
        c = 5
      }
      for (; c < spec.columns; c++) {
        if (c % 3 === 0) xml += `<c r="${letters[c]}${rowNumber}" t="s"><v>${index.get(fillerWord(r + c))}</v></c>`
        else xml += `<c r="${letters[c]}${rowNumber}"><v>${Math.round((row.hours * (c + 1)) % 97)}</v></c>`
      }
      buffer += `${xml}</row>`
      if (r % 500 === 499) {
        yield buffer
        buffer = ''
      }
    }
    yield `${buffer}</sheetData></worksheet>`
  }

  async function* tinySheet(): AsyncGenerator<string> {
    yield `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`
  }

  for (const [i, file] of sheetFiles.entries()) await sink.addStream(file, i === 0 ? mainSheet() : tinySheet())
  await sink.finish()
  return { path, rows: spec.rows, columns: spec.columns }
}
