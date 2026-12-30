// Escapes text for XML element content and for double- or single-quoted attribute values.
// The ampersand is replaced first so the entities produced below are never escaped twice.
export const escapeXml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
