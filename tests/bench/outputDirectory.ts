import { lstat, mkdir, mkdtemp, readdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

export class UnsafeOutputDirectoryError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'UnsafeOutputDirectoryError'
  }
}

export interface OutputDirectoryOptions {
  // The destination may neither contain nor be contained by this directory.
  readonly repositoryRoot: string
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

// Returns a directory that is guaranteed to be new or empty. Nothing is ever deleted: an unsafe or
// non-empty destination is refused, so a mistyped path can never destroy existing files.
export async function prepareOutputDirectory(
  requested: string | undefined,
  options: OutputDirectoryOptions,
): Promise<string> {
  if (requested === undefined) return mkdtemp(join(tmpdir(), 'wf-homologation-'))

  const target = resolve(requested)
  const exact = [parse(target).root, homedir(), tmpdir()].map((path) => resolve(path))
  if (exact.includes(target)) throw new UnsafeOutputDirectoryError('The destination is a protected system directory.')
  const repository = resolve(options.repositoryRoot)
  if (isInside(repository, target) || isInside(target, repository)) {
    throw new UnsafeOutputDirectoryError('The destination overlaps the repository.')
  }

  const existing = await lstat(target).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (existing === undefined) {
    await mkdir(target, { recursive: true })
    return target
  }
  if (!existing.isDirectory()) throw new UnsafeOutputDirectoryError('The destination is not a plain directory.')
  if ((await readdir(target)).length > 0) throw new UnsafeOutputDirectoryError('The destination directory is not empty.')
  return target
}
