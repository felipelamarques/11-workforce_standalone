import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipPart {
  readonly name: string
  readonly data: Uint8Array | string
  readonly stored?: boolean
  // Deliberately wrong header values for negative tests.
  readonly crc?: number
  readonly declaredSize?: number
  readonly method?: number
}

const encoder = new TextEncoder()

// Minimal in-memory ZIP writer for hand-crafted (including deliberately damaged) OOXML parts.
export function buildZip(parts: readonly ZipPart[]): Uint8Array {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const part of parts) {
    const raw = typeof part.data === 'string' ? encoder.encode(part.data) : part.data
    const body = part.stored === true ? Buffer.from(raw) : deflateRawSync(raw)
    const name = Buffer.from(part.name, 'utf8')
    const method = part.method ?? (part.stored === true ? 0 : 8)
    const crc = part.crc ?? crc32(raw)
    const declared = part.declaredSize ?? raw.length

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(declared, 22)
    local.writeUInt16LE(name.length, 26)
    chunks.push(local, name, body)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(declared, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)
    offset += local.length + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(parts.length, 8)
  end.writeUInt16LE(parts.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...chunks, directory, end]))
}

export type OoxmlCell = string | number | boolean | null | { readonly formula: string; readonly cached: number | string }

export interface MinimalOoxmlOptions {
  readonly sheetName?: string
  readonly rows: readonly (readonly OoxmlCell[])[]
  readonly date1904?: boolean
  // Use shared strings (default) or inline strings for text cells.
  readonly inlineStrings?: boolean
  readonly truncateSheetAt?: number
  readonly omitSheetPart?: boolean
  readonly declaredDimension?: string
  // Replaces the generated worksheet / shared-strings XML (for malformed-XML tests).
  readonly sheetXml?: string
  readonly sharedXml?: string
  // Per-part header overrides applied by entry name, and extra parts to append.
  readonly overrides?: Readonly<Record<string, Partial<ZipPart>>>
  readonly extraParts?: readonly ZipPart[]
}

const column = (index: number): string => {
  let n = index + 1
  let out = ''
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function minimalOoxml(options: MinimalOoxmlOptions): Uint8Array {
  const sheetName = options.sheetName ?? 'Data'
  const shared: string[] = []
  const sharedIndex = new Map<string, number>()
  const rowsXml = options.rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${column(c)}${r + 1}`
          if (cell === null) return ''
          if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`
          if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`
          if (typeof cell === 'object') {
            const type = typeof cell.cached === 'string' ? ' t="str"' : ''
            return `<c r="${ref}"${type}><f>${escapeXml(cell.formula)}</f><v>${escapeXml(String(cell.cached))}</v></c>`
          }
          if (options.inlineStrings === true) return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`
          let index = sharedIndex.get(cell)
          if (index === undefined) {
            index = shared.length
            shared.push(cell)
            sharedIndex.set(cell, index)
          }
          return `<c r="${ref}" t="s"><v>${index}</v></c>`
        })
        .join('')
      return `<row r="${r + 1}">${cells}</row>`
    })
    .join('')
  const width = options.rows.reduce((max, row) => Math.max(max, row.length), 1)
  const dimension = options.declaredDimension ?? `A1:${column(width - 1)}${Math.max(1, options.rows.length)}`
  let sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimension}"/><sheetData>${rowsXml}</sheetData></worksheet>`
  if (options.truncateSheetAt !== undefined) sheetXml = sheetXml.slice(0, options.truncateSheetAt)

  const sharedXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">` +
    shared.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join('') +
    '</sst>'

  const parts: ZipPart[] = [
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<workbookPr${options.date1904 === true ? ' date1904="1"' : ''}/>` +
        `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
    },
    { name: 'xl/sharedStrings.xml', data: sharedXml },
  ]
  if (options.omitSheetPart !== true) parts.push({ name: 'xl/worksheets/sheet1.xml', data: options.sheetXml ?? sheetXml })
  parts.push(...(options.extraParts ?? []))
  return buildZip(
    parts.map((part) => {
      const patch = options.overrides?.[part.name]
      const data = part.name === 'xl/sharedStrings.xml' && options.sharedXml !== undefined ? options.sharedXml : part.data
      return { ...part, data, ...patch }
    }),
  )
}
