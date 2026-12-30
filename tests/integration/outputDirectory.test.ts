import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { UnsafeOutputDirectoryError, prepareOutputDirectory } from '../bench/outputDirectory.ts'

const sandbox = await mkdtemp(join(tmpdir(), 'wf-outdir-test-'))
afterAll(() => rm(sandbox, { recursive: true, force: true }))

const repositoryRoot = join(sandbox, 'repository')

describe('prepareOutputDirectory', () => {
  it('creates a new directory and accepts an existing empty one', async () => {
    const created = join(sandbox, 'new', 'nested')
    expect(await prepareOutputDirectory(created, { repositoryRoot })).toBe(created)
    expect((await stat(created)).isDirectory()).toBe(true)
    expect(await prepareOutputDirectory(created, { repositoryRoot })).toBe(created)
  })

  it('refuses a non-empty directory and leaves its files untouched', async () => {
    const occupied = join(sandbox, 'occupied')
    await mkdir(occupied)
    await writeFile(join(occupied, 'keep.txt'), 'important')
    await expect(prepareOutputDirectory(occupied, { repositoryRoot })).rejects.toBeInstanceOf(UnsafeOutputDirectoryError)
    expect(await readFile(join(occupied, 'keep.txt'), 'utf8')).toBe('important')
  })

  it('refuses filesystem roots and system directories', async () => {
    await expect(prepareOutputDirectory(parse(sandbox).root, { repositoryRoot })).rejects.toBeInstanceOf(UnsafeOutputDirectoryError)
    await expect(prepareOutputDirectory(tmpdir(), { repositoryRoot })).rejects.toBeInstanceOf(UnsafeOutputDirectoryError)
  })

  it('refuses the repository, its subdirectories and its ancestors', async () => {
    await mkdir(repositoryRoot, { recursive: true })
    for (const target of [repositoryRoot, join(repositoryRoot, 'fixtures'), sandbox]) {
      await expect(prepareOutputDirectory(target, { repositoryRoot })).rejects.toBeInstanceOf(UnsafeOutputDirectoryError)
    }
    await expect(stat(join(repositoryRoot, 'fixtures'))).rejects.toThrow()
  })

  it('refuses a destination that is a file', async () => {
    const file = join(sandbox, 'plain-file')
    await writeFile(file, 'x')
    await expect(prepareOutputDirectory(file, { repositoryRoot })).rejects.toBeInstanceOf(UnsafeOutputDirectoryError)
  })

  it('creates a unique dedicated directory when none is requested', async () => {
    const first = await prepareOutputDirectory(undefined, { repositoryRoot })
    const second = await prepareOutputDirectory(undefined, { repositoryRoot })
    try {
      expect(first).not.toBe(second)
      expect(first.startsWith(tmpdir())).toBe(true)
    } finally {
      await rm(first, { recursive: true, force: true })
      await rm(second, { recursive: true, force: true })
    }
  })
})
