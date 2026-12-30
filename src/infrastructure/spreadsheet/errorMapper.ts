import type { ImportIssue } from '../../domain/spreadsheet/types.ts'
import { ReaderLimitError } from '../../application/ports/spreadsheetReader.ts'

// Maps parser exceptions to structured issues without leaking raw parser internals.
export function mapReadError(error: unknown): ImportIssue {
  if (error instanceof ReaderLimitError) {
    return { severity: 'fatal', code: error.code, message: error.message }
  }
  const text = error instanceof Error ? error.message : String(error)

  if (/password|encrypt/i.test(text)) {
    return { severity: 'fatal', code: 'PASSWORD_PROTECTED', message: 'The file is password-protected or encrypted.' }
  }
  if (error instanceof RangeError || /invalid string length|allocation|out of memory|too large/i.test(text)) {
    return { severity: 'fatal', code: 'RESOURCE_EXHAUSTED', message: 'The file exceeds the memory available for processing.' }
  }
  return { severity: 'fatal', code: 'CORRUPT_FILE', message: 'The file is corrupt or could not be parsed.' }
}
