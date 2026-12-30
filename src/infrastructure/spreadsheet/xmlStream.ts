import { SaxesParser } from 'saxes'
import { ReaderLimitError } from '../../application/ports/spreadsheetReader.ts'

const XMLNS_URI = 'http://www.w3.org/2000/xmlns/'

export interface XmlHandlers {
  // Element names are local names. Only elements in an accepted namespace are reported.
  // Unprefixed attributes are keyed by local name; namespaced ones as "{uri}local".
  open?(name: string, attributes: Readonly<Record<string, string>>, selfClosing: boolean): void
  close?(name: string): void
  text?(text: string): void
}

export interface XmlExpectation {
  // Required local name and namespace of the document element.
  readonly root: string
  readonly namespaces: readonly string[]
}

// Incrementally tokenizes XML with the strict saxes parser. The parser never sees more than one
// decompressed chunk at a time. Any well-formedness violation, DTD, unsupported encoding,
// unexpected root element or namespace, or premature end of input throws, so truncated or
// foreign parts can never be treated as a valid OOXML part. Elements (and their text) outside
// the accepted namespaces, such as markup-compatibility extensions, are skipped as a subtree.
// The generator yields after each chunk so the caller can drain whatever the handlers produced.
export async function* pumpXml(
  chunks: AsyncIterable<Uint8Array>,
  expectation: XmlExpectation,
  handlers: XmlHandlers,
): AsyncGenerator<void> {
  const parser = new SaxesParser({ xmlns: true, position: false })
  let depth = 0
  let foreignDepth = 0
  let sawRoot = false
  let lastAcceptedUri = ''
  const acceptedUris = new Set(expectation.namespaces)
  const fail = (message: string): never => {
    throw new ReaderLimitError('CORRUPT_FILE', message)
  }
  // No 'error' listener on purpose: registering one makes saxes dramatically slower (about 4x on
  // large worksheets). Without it saxes throws a plain Error, which is mapped below.
  parser.on('doctype', () => fail('XML DTD declarations are not allowed.'))
  parser.on('xmldecl', (declaration) => {
    if (declaration.encoding !== undefined && !/^utf-8$/i.test(declaration.encoding)) {
      throw new ReaderLimitError('UNSUPPORTED_FORMAT', 'Only UTF-8 encoded XML parts are supported.')
    }
  })
  const { open, close, text } = handlers
  parser.on('opentag', (tag) => {
    depth += 1
    const accepted = tag.uri === lastAcceptedUri || acceptedUris.has(tag.uri)
    if (!sawRoot) {
      sawRoot = true
      if (!accepted || tag.local !== expectation.root) {
        fail('The XML part does not have the expected OOXML root element and namespace.')
      }
    }
    if (foreignDepth > 0 || !accepted) {
      foreignDepth += 1
      return
    }
    lastAcceptedUri = tag.uri
    if (open === undefined) return
    const attributes: Record<string, string> = {}
    for (const key in tag.attributes) {
      const attribute = tag.attributes[key] as { prefix: string; local: string; uri: string; value: string }
      // Namespace declarations carry the xmlns namespace and are never reported.
      if (attribute.uri === XMLNS_URI) continue
      attributes[attribute.uri === '' ? attribute.local : `{${attribute.uri}}${attribute.local}`] = attribute.value
    }
    open(tag.local, attributes, tag.isSelfClosing)
  })
  parser.on('closetag', (tag) => {
    depth -= 1
    if (foreignDepth > 0) {
      foreignDepth -= 1
      return
    }
    close?.(tag.local)
  })
  if (text !== undefined) {
    const guarded = (value: string): void => {
      if (foreignDepth === 0 && depth > 0) text(value)
    }
    parser.on('text', guarded)
    parser.on('cdata', guarded)
  }

  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for await (const chunk of chunks) {
      parser.write(decoder.decode(chunk, { stream: true }))
      yield
    }
    parser.write(decoder.decode())
    parser.close()
  } catch (error) {
    if (error instanceof ReaderLimitError) throw error
    if (error instanceof TypeError) fail('An XML part is not valid UTF-8.')
    if (error !== null && typeof error === 'object' && error.constructor === Error) {
      fail('A worksheet or workbook part is not well-formed XML.')
    }
    throw error
  }
}

export async function runXml(
  chunks: AsyncIterable<Uint8Array>,
  expectation: XmlExpectation,
  handlers: XmlHandlers,
): Promise<void> {
  const pump = pumpXml(chunks, expectation, handlers)
  while (!(await pump.next()).done) {
    // Drained only for its side effects on the handlers.
  }
}
