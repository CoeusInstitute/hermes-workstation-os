import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readForEdit, writeEdited } from '../src/main/files'

let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hw-files-'))
  file = join(dir, 'note.md')
  await writeFile(file, 'one')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('files', () => {
  it('reads then writes', async () => {
    expect((await readForEdit(file)).text).toBe('one')
    await writeEdited(file, 'two')
    expect(await readFile(file, 'utf8')).toBe('two')
  })

  it('refuses a path that was never read', async () => {
    await expect(writeEdited(file, 'x')).rejects.toThrow('not opened')
  })

  it('refuses a stale write and keeps the outside change; force overwrites', async () => {
    await readForEdit(file)
    await writeFile(file, 'outside')
    await utimes(file, new Date(), new Date(Date.now() + 10_000)) // a different mtime on any filesystem clock
    await expect(writeEdited(file, 'mine')).rejects.toMatchObject({ code: 'CHANGED_ON_DISK' })
    expect(await readFile(file, 'utf8')).toBe('outside')
    await writeEdited(file, 'mine', true)
    expect(await readFile(file, 'utf8')).toBe('mine')
  })

  it('checks an editor against the version it loaded itself, not the last one another viewer read', async () => {
    const mine = (await readForEdit(file)).mtimeMs
    await writeFile(file, 'outside')
    await utimes(file, new Date(), new Date(Date.now() + 10_000))
    const theirs = (await readForEdit(file)).mtimeMs // the explorer's preview reads the newer version
    await expect(writeEdited(file, 'mine', false, mine)).rejects.toMatchObject({ code: 'CHANGED_ON_DISK' })
    expect(await readFile(file, 'utf8')).toBe('outside')
    await writeEdited(file, 'theirs', false, theirs)
    expect(await readFile(file, 'utf8')).toBe('theirs')
  })

  it('refuses relative and UNC paths', async () => {
    await expect(readForEdit('note.md')).rejects.toThrow('absolute')
    await expect(readForEdit('\\\\server\\share\\a.md')).rejects.toThrow('absolute')
  })

  it('leaves no temp file after a failed write', async () => {
    await readForEdit(file)
    await rm(file)
    await mkdir(file) // the rename onto a non-empty directory must fail
    await writeFile(join(file, 'keep'), '')
    await expect(writeEdited(file, 'x', true)).rejects.toThrow()
    expect((await readdir(dir)).filter(n => n.endsWith('.tmp'))).toEqual([])
  })
})
