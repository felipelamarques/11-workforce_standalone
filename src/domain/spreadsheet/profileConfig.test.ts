import { describe, expect, it } from 'vitest'
import { parseProfileConfig } from './profileConfig.ts'

describe('parseProfileConfig', () => {
  it('normalizes aliases and builds a custom profile', () => {
    const result = parseProfileConfig({
      columns: [
        { field: 'key', aliases: ['  Código_Chave '], type: 'id', required: true },
        { field: 'note', aliases: ['Note'], type: 'text', required: false },
      ],
    })
    expect(result.ok && result.profile.columns[0]?.aliases).toEqual(['codigo chave'])
    expect(result.ok && result.profile.id).toBe('custom')
  })

  it('rejects invalid shapes without echoing values', () => {
    const secret = 'SECRET-VALUE'
    const result = parseProfileConfig({ columns: [{ field: secret, aliases: [], type: 'weird', required: 'yes' }] })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  it('requires at least one required column and unique fields', () => {
    const optionalOnly = parseProfileConfig({ columns: [{ field: 'a', aliases: ['a'], type: 'text', required: false }] })
    expect(optionalOnly.ok).toBe(false)
    const duplicate = parseProfileConfig({
      columns: [
        { field: 'a', aliases: ['a'], type: 'text', required: true },
        { field: 'a', aliases: ['b'], type: 'text', required: true },
      ],
    })
    expect(duplicate.ok).toBe(false)
    expect(parseProfileConfig('x').ok).toBe(false)
  })
})
