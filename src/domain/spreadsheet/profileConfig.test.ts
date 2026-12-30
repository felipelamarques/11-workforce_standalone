import { describe, expect, it } from 'vitest'
import { parseProfileConfig, parseWorkbookContractConfig } from './profileConfig.ts'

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

  it('keeps column presence independent from nullability and validates explicit numeric locale settings', () => {
    const result = parseProfileConfig({
      columns: [
        {
          field: 'amount',
          aliases: ['Amount'],
          type: 'number',
          required: true,
          nullable: true,
          numericText: { decimalSeparator: ',', groupSeparator: '.' },
        },
      ],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.profile.columns[0]).toMatchObject({
        required: true,
        nullable: true,
        numericText: { decimalSeparator: ',', groupSeparator: '.' },
      })
    }
    expect(parseProfileConfig({
      columns: [
        { field: 'amount', aliases: ['Amount'], type: 'number', required: true, numericText: { decimalSeparator: '.', groupSeparator: '.' } },
      ],
    }).ok).toBe(false)
    expect(parseProfileConfig({
      columns: [
        { field: 'category', aliases: ['Category'], type: 'text', required: true, allowedValues: [] },
      ],
    }).ok).toBe(false)
  })

  it('parses per-field business relevance, missing-value severity and record retention', () => {
    const result = parseProfileConfig({
      columns: [{
        field: 'employeeId',
        aliases: ['Employee ID'],
        type: 'id',
        required: true,
        nullable: true,
        businessRelevant: true,
        missingValueSeverity: 'warning',
        retainRecordWhenMissing: true,
      }],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.profile.columns[0]).toMatchObject({
        required: true,
        nullable: true,
        businessRelevant: true,
        missingValueSeverity: 'warning',
        retainRecordWhenMissing: true,
      })
    }
    expect(parseProfileConfig({
      columns: [{
        field: 'employeeId',
        aliases: ['Employee ID'],
        type: 'id',
        required: true,
        businessRelevant: false,
        missingValueSeverity: 'warning',
      }],
    }).ok).toBe(false)
  })

  it('parses typed multi-table contracts and rejects malformed table configuration', () => {
    const result = parseWorkbookContractConfig({
      id: 'mapping',
      version: '1',
      tables: [
        {
          id: 'area',
          required: true,
          worksheetAliases: [' Profit_Center '],
          columns: [{ field: 'area', aliases: ['Area'], type: 'text', required: true, nullable: false }],
        },
        {
          id: 'optional',
          required: false,
          columns: [{
            field: 'note',
            aliases: ['Note'],
            type: 'text',
            required: true,
            nullable: true,
            businessRelevant: true,
            missingValueSeverity: 'warning',
            retainRecordWhenMissing: true,
          }],
        },
      ],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.contract.tables[0]?.worksheetAliases).toEqual(['profit center'])
      expect(result.contract.tables[1]?.columns[0]).toMatchObject({
        businessRelevant: true,
        missingValueSeverity: 'warning',
        retainRecordWhenMissing: true,
      })
    }
    expect(parseWorkbookContractConfig({
      id: 'bad',
      version: '1',
      tables: [{ id: 'duplicate', required: true, columns: [{ field: 'x', aliases: [], type: 'text', required: true }] }],
    }).ok).toBe(false)
  })
})
