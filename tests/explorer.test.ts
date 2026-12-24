import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyChanges, checkChanges, compress, create, extract, type FxHooks, recycle, renameTo, saveImage, transfer, undoLast } from '../src/main/fxOps'
import { ATTR, compileQuery, crumbs, freeName, parentOf, previewWidth, sizeText, sortEntries, thumbUrl, tidyPath, unpack, type FxEntry } from '../src/shared/explorer'

const entry = (name: string, more: Partial<FxEntry> = {}): FxEntry => ({ name, path: `C:\\x\\${name}`, dir: false, size: 0, mtime: 0, attr: 0, ext: name.split('.').pop() ?? '', ...more })

describe('explorer: paths, names and search (shared)', () => {
  it('tidies what is typed and walks up to Home', () => {
    expect(tidyPath('"c:/Users/alex/"')).toBe('C:\\Users\\alex')
    expect(tidyPath('/d/Projects')).toBe('D:\\Projects')
    expect(tidyPath('e:')).toBe('E:\\')
    expect(parentOf('C:\\a')).toBe('C:\\')
    expect(parentOf('C:\\')).toBe('')
    expect(crumbs('C:\\a\\b').map(c => c.path)).toEqual(['C:\\', 'C:\\a', 'C:\\a\\b'])
  })
  it('unpacks a listing, and a search result keeps its folder', () => {
    const got = unpack('D:\\r', { names: 'sub\\One é.TXT\0two', size: Float64Array.of(5, 0), mtime: Float64Array.of(1, 2), attr: Uint32Array.of(0, ATTR.dir) })
    expect(got[0]).toMatchObject({ name: 'One é.TXT', path: 'D:\\r\\sub\\One é.TXT', ext: 'txt', dir: false })
    expect(got[1]).toMatchObject({ dir: true, ext: '' })
    expect(unpack('D:\\r', { names: '', size: new Float64Array(), mtime: new Float64Array(), attr: new Uint32Array() })).toEqual([])
  })
  it('searches by words, wildcards and filters, and says what is wrong with a filter', () => {
    const now = Date.UTC(2026, 11, 22)
    const day = 86_400_000
    const has = (q: string, e: FxEntry) => compileQuery(q, now)!(e)
    const deck = entry('Quarterly Proposal v2.pptx', { size: 20 * 1024 ** 2, mtime: now - 3 * day })
    expect(has('quarterly proposal', deck)).toBe(true)
    expect(has('quarterly -v2', deck)).toBe(false)
    expect(has('"ly prop"', deck)).toBe(true)
    expect(has('*.pptx', deck)).toBe(true)
    expect(has('*.ppt', deck)).toBe(false)
    expect(has('type:slides size:>10mb modified:7d', deck)).toBe(true)
    expect(has('size:<10mb', deck)).toBe(false)
    expect(has('older:7d', deck)).toBe(false)
    expect(has('ext:pdf,.pptx', deck)).toBe(true)
    expect(has('type:folder', entry('a', { dir: true }))).toBe(true)
    expect(compileQuery('  ')).toBeNull()
    expect(compileQuery('size:')).toBeNull() // still being typed
    expect(() => compileQuery('size:big')).toThrow(/not a size/)
    expect(() => compileQuery('type:thing')).toThrow(/no type "thing"/)
    expect(() => compileQuery('modified:soon')).toThrow(/not a time span/)
  })
  it('sorts folders first and numbers as numbers', () => {
    const list = [entry('b10.txt', { size: 1 }), entry('b9.txt', { size: 3 }), entry('z', { dir: true })]
    expect(sortEntries(list, 'name', false).map(e => e.name)).toEqual(['z', 'b9.txt', 'b10.txt'])
    expect(sortEntries(list, 'size', true).map(e => e.name)).toEqual(['z', 'b9.txt', 'b10.txt'])
    expect(sortEntries(list, 'name', true).map(e => e.name)).toEqual(['z', 'b10.txt', 'b9.txt'])
  })
  it('names copies as Windows does and sizes the preview to the picture', () => {
    expect(freeName('plan.txt', '- Copy', n => n === 'plan - Copy.txt')).toBe('plan - Copy (2).txt')
    expect(freeName('.env', '- Copy', () => false)).toBe('.env - Copy')
    expect(previewWidth('image', 0.5, 800, 2000)).toBeLessThan(previewWidth('image', 1.2, 800, 2000))
    expect(previewWidth('image', 9, 800, 2000)).toBe(860)
    expect(previewWidth('image', 2, 800, 400)).toBe(400)
    expect(sizeText(1536)).toBe('1.5 KB')
    expect(thumbUrl({ path: 'C:\\a b\\#1.png', mtime: 5.4 }, 256)).toBe('hw-file://thumb/C:/a%20b/%231.png?s=256&v=5')
  })
})

describe('explorer: what it does to files (main), on a real folder', () => {
  let root = '', bin = '', binned: string[] = []
  const at = (...parts: string[]) => join(root, ...parts)
  const hooks: FxHooks = { trash: async path => { renameSync(path, join(bin, `${binned.length}-${basename(path)}`)); binned.push(path) } }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fx-')); bin = mkdtempSync(join(tmpdir(), 'fx-bin-')); binned = []
    mkdirSync(at('a', 'sub'), { recursive: true }); mkdirSync(at('b'))
    writeFileSync(at('a', 'one.txt'), 'new'); writeFileSync(at('a', 'sub', 'two.txt'), '2'); writeFileSync(at('b', 'one.txt'), 'old')
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }) })

  it('asks before a name is taken, and touches nothing until answered', async () => {
    const asked = await transfer('move', [at('a', 'one.txt'), at('a', 'sub')], at('b'), 'ask', hooks)
    expect(asked).toMatchObject({ conflicts: [at('a', 'one.txt')], done: [] })
    expect(existsSync(at('a', 'sub', 'two.txt'))).toBe(true)
  })
  it('replaces through the Recycle Bin, keeps both, or skips', async () => {
    await transfer('copy', [at('a', 'one.txt')], at('b'), 'both', hooks)
    expect(readFileSync(at('b', 'one - Copy.txt'), 'utf8')).toBe('new')
    expect((await transfer('copy', [at('a', 'one.txt')], at('b'), 'skip', hooks)).done).toEqual([])
    expect(readFileSync(at('b', 'one.txt'), 'utf8')).toBe('old')
    await transfer('copy', [at('a', 'one.txt')], at('b'), 'replace', hooks)
    expect(readFileSync(at('b', 'one.txt'), 'utf8')).toBe('new')
    expect(binned).toEqual([at('b', 'one.txt')])
    expect(readFileSync(join(bin, '0-one.txt'), 'utf8')).toBe('old')
  })
  it('two sources of one name in one go never land on each other', async () => {
    writeFileSync(at('a', 'sub', 'one.txt'), 'third')
    mkdirSync(at('c'))
    expect((await transfer('copy', [at('a', 'one.txt'), at('a', 'sub', 'one.txt')], at('c'), 'ask', hooks)).conflicts).toHaveLength(1)
    await transfer('copy', [at('a', 'one.txt'), at('a', 'sub', 'one.txt')], at('c'), 'replace', hooks)
    expect([readFileSync(at('c', 'one.txt'), 'utf8'), readFileSync(at('c', 'one - Copy.txt'), 'utf8')]).toEqual(['new', 'third'])
    expect(binned).toEqual([])
  })
  it('undoes a move, a copy, a rename and a new folder', async () => {
    await transfer('move', [at('a', 'sub')], at('b'), 'ask', hooks)
    expect(existsSync(at('b', 'sub', 'two.txt'))).toBe(true)
    await undoLast(hooks)
    expect(existsSync(at('a', 'sub', 'two.txt'))).toBe(true)
    await transfer('copy', [at('a', 'one.txt')], at('a'), 'ask', hooks)
    expect(existsSync(at('a', 'one - Copy.txt'))).toBe(true)
    await undoLast(hooks)
    expect(existsSync(at('a', 'one - Copy.txt'))).toBe(false)
    expect(await renameTo(at('a', 'one.txt'), 'ONE.txt')).toBe(at('a', 'ONE.txt')) // letter case only
    await undoLast(hooks)
    expect(await create(at('a'), 'folder', 'sub')).toBe(at('a', 'sub (2)'))
    await undoLast(hooks)
    expect(existsSync(at('a', 'sub (2)'))).toBe(false)
  })
  it('an undo leaves alone what has changed since', async () => {
    await transfer('move', [at('a', 'one.txt')], at('a', 'sub'), 'ask', hooks)
    writeFileSync(at('a', 'one.txt'), 'someone else')
    await expect(undoLast(hooks)).rejects.toThrow(/except for one.txt: .*already there/)
    expect(readFileSync(at('a', 'one.txt'), 'utf8')).toBe('someone else')
  })
  it('refuses what would do harm', async () => {
    expect((await transfer('move', [at('a')], at('a', 'sub'), 'ask', hooks)).failed[0].why).toMatch(/into itself/)
    const hermes = join(process.env.LOCALAPPDATA ?? '', 'hermes', 'fx-never.txt')
    for (const path of ['C:\\', homedir(), process.env.LOCALAPPDATA!, process.env.SystemRoot!, join(process.env.LOCALAPPDATA ?? '', 'hermes'), hermes, '\\\\server\\share\\x', 'relative.txt']) {
      expect((await recycle([path], hooks)).failed, path).toHaveLength(1)
    }
    await expect(create(join(process.env.LOCALAPPDATA ?? '', 'hermes'), 'file', 'fx-never.txt')).rejects.toThrow(/Hermes's own folder/)
    expect((await transfer('copy', [at('a', 'one.txt')], join(process.env.LOCALAPPDATA ?? '', 'hermes'), 'ask', hooks)).failed).toHaveLength(1)
    await expect(renameTo(at('a', 'one.txt'), '..\\out.txt')).rejects.toThrow(/cannot hold/)
    await expect(renameTo(at('a', 'one.txt'), 'sub')).rejects.toThrow(/already exists/)
    expect(binned).toEqual([])
  })
  it('never recycles a folder that holds what is being moved', async () => {
    mkdirSync(at('box', 'box'), { recursive: true }); writeFileSync(at('box', 'box', 'in.txt'), 'kept')
    const out = await transfer('move', [at('box', 'box')], root, 'replace', hooks)
    expect(out.failed[0].why).toMatch(/inside the folder it would replace/)
    expect(readFileSync(at('box', 'box', 'in.txt'), 'utf8')).toBe('kept')
    expect(binned).toEqual([])
  })
  it('a file that appears at the destination meanwhile is neither overwritten nor recycled', async () => {
    for (const kind of ['move', 'copy'] as const) {
      const late = { ...hooks, progress: () => writeFileSync(at('b', 'two.txt'), 'theirs') }
      expect((await transfer(kind, [at('a', 'sub', 'two.txt')], at('b'), 'ask', late)).failed[0].why).toMatch(/already there/)
      expect([readFileSync(at('b', 'two.txt'), 'utf8'), readFileSync(at('a', 'sub', 'two.txt'), 'utf8')]).toEqual(['theirs', '2'])
      rmSync(at('b', 'two.txt'))
    }
    expect(binned).toEqual([])
  })
  it('a replace that is stopped or fails leaves the old one where it was', async () => {
    mkdirSync(at('b', 'a')); writeFileSync(at('b', 'a', 'old.txt'), 'old')
    let seen = 0
    const stopped = await transfer('copy', [at('a')], at('b'), 'replace', { ...hooks, stopped: () => seen > 1, progress: () => { seen += 1 } })
    expect(stopped).toMatchObject({ stopped: true, done: [] })
    const refuse = { trash: async () => { throw new Error('no Recycle Bin here') } }
    for (const kind of ['copy', 'move'] as const) expect((await transfer(kind, [at('a', 'one.txt')], at('b'), 'replace', refuse)).failed[0].why).toMatch(/no Recycle Bin/)
    expect([readFileSync(at('b', 'a', 'old.txt'), 'utf8'), readFileSync(at('b', 'one.txt'), 'utf8'), readFileSync(at('a', 'one.txt'), 'utf8')]).toEqual(['old', 'old', 'new'])
    expect(readdirSync(at('b')).sort()).toEqual(['a', 'one.txt']) // no .part left
    expect(binned).toEqual([])
  })
  it('an undo says so when the last change was a trip to the Recycle Bin, and keeps what was worked on since', async () => {
    await transfer('copy', [at('a', 'sub')], at('b'), 'ask', hooks)
    await recycle([at('b', 'one.txt')], hooks)
    expect(await undoLast(hooks)).toMatch(/one.txt went to the Recycle Bin/)
    expect(existsSync(at('b', 'sub', 'two.txt'))).toBe(true)
    const later = new Date(Date.now() + 5000)
    writeFileSync(at('b', 'sub', 'two.txt'), 'worked on'); utimesSync(at('b', 'sub', 'two.txt'), later, later)
    await expect(undoLast(hooks)).rejects.toThrow(/except for sub: It has been changed since/)
    const file = await create(at('a'), 'file', 'typed.txt')
    writeFileSync(file, 'text'); utimesSync(file, later, later)
    await expect(undoLast(hooks)).rejects.toThrow(/except for typed.txt/)
    expect([readFileSync(at('b', 'sub', 'two.txt'), 'utf8'), readFileSync(file, 'utf8')]).toEqual(['worked on', 'text'])
  })
  it('does not recycle an original whose copy could not be made, before or after the check', async () => {
    const plan = [{ kind: 'copy' as const, from: at('a', 'one.txt'), to: at('b', 'one.txt') }, { kind: 'trash' as const, from: at('a', 'one.txt') }]
    expect((await checkChanges(plan)).map(c => Boolean(c.problem))).toEqual([true, true])
    const free = [{ ...plan[0], to: at('b', 'free.txt') }, plan[1]]
    const late = { ...hooks, progress: (i: number) => { if (i === 0) writeFileSync(at('b', 'free.txt'), 'theirs') } }
    expect((await applyChanges(free, late)).failed).toHaveLength(2)
    expect([existsSync(at('a', 'one.txt')), readFileSync(at('b', 'free.txt'), 'utf8')]).toEqual([true, 'theirs'])
    expect((await checkChanges([{ kind: 'trash', from: at('a', 'one.txt'), to: at('b', 'x.txt') }]))[0].to).toBeUndefined()
  })
  it('an undo keeps a file modified while the rest was still being copied', async () => {
    writeFileSync(at('a', 'zz.txt'), 'z')
    const during = { ...hooks, progress: (i: number) => { if (i === 1) writeFileSync(at('b', 'two.txt'), 'edited meanwhile') } }
    await transfer('copy', [at('a', 'sub', 'two.txt'), at('a', 'zz.txt')], at('b'), 'ask', during)
    await expect(undoLast(hooks)).rejects.toThrow(/except for two.txt: It has been changed since/)
    expect([readFileSync(at('b', 'two.txt'), 'utf8'), existsSync(at('b', 'zz.txt'))]).toEqual(['edited meanwhile', false])
  })
  it('an undo keeps a copy that was replaced by an older-dated file', async () => {
    await transfer('copy', [at('a', 'sub')], at('b'), 'ask', hooks)
    const long = new Date(2020, 1, 1)
    writeFileSync(at('b', 'sub', 'two.txt'), '9'); utimesSync(at('b', 'sub', 'two.txt'), long, long)
    await expect(undoLast(hooks)).rejects.toThrow(/changed since/)
    expect(readFileSync(at('b', 'sub', 'two.txt'), 'utf8')).toBe('9')
  })
  it('undoes a proposal backwards, so a name used twice comes back right', async () => {
    const out = await applyChanges([
      { kind: 'folder', to: at('old') }, { kind: 'move', from: at('a', 'one.txt'), to: at('old', 'one-old.txt') }, { kind: 'copy', from: at('b', 'one.txt'), to: at('a', 'one.txt') },
      { kind: 'copy', from: at('a', 'sub', 'two.txt'), to: at('x.txt') }, { kind: 'move', from: at('x.txt'), to: at('y.txt') }
    ], hooks)
    expect(out.failed).toEqual([])
    await undoLast(hooks)
    expect(readFileSync(at('a', 'one.txt'), 'utf8')).toBe('new')
    expect([at('old'), at('x.txt'), at('y.txt')].map(p => existsSync(p))).toEqual([false, false, false])
  })
  it('a move back that ends in both places says so', async () => {
    await transfer('move', [at('a', 'one.txt')], at('a', 'sub'), 'ask', hooks)
    rmSync(at('a', 'sub', 'one.txt'))
    await expect(undoLast(hooks)).rejects.toThrow(/one.txt: It is not there any more/)
  })
  it('a line whose source an earlier line takes away is caught by the check', async () => {
    const checked = await checkChanges([{ kind: 'trash', from: at('a') }, { kind: 'move', from: at('a', 'one.txt'), to: at('b', 'kept.txt') }])
    expect(checked[1].problem).toMatch(/not there/)
  })
  it('refuses a name that ends in a space instead of acting on its neighbour', async () => {
    for (const end of [' ', '\u00a0', '.']) expect((await recycle([at('a', 'one.txt') + end], hooks)).failed[0].why).toMatch(/ends in a space/)
    expect(existsSync(at('a', 'one.txt'))).toBe(true)
  })
  describe('archives', () => {
    const left = (dir: string) => readdirSync(dir).filter(n => n.endsWith('.part'))
    /** A zip with names tar would never write itself: stored, one entry. */
    const zipOf = (name: string, text: string) => {
      const n = Buffer.from(name), d = Buffer.from(text), crc = crc32(d), head = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22)
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14); head.writeUInt32LE(d.length, 18); head.writeUInt32LE(d.length, 22); head.writeUInt16LE(n.length, 26)
      dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(d.length, 20); dir.writeUInt32LE(d.length, 24); dir.writeUInt16LE(n.length, 28)
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + d.length, 16)
      return Buffer.concat([head, n, d, dir, n, end])
    }
    it('packs and unpacks odd names, and never lands on what is there', async () => {
      writeFileSync(at('a', '-rf ü 日本 [x] & $(1).txt'), 'odd')
      const zip = await compress([at('a', '-rf ü 日本 [x] & $(1).txt'), at('a', 'sub')], hooks)
      expect(zip).toBe(at('a', 'a.zip'))
      expect(await compress([at('a', 'sub')], hooks)).toBe(at('a', 'sub.zip'))
      const one = await extract(zip, undefined, hooks), two = await extract(zip, at('b'), hooks), three = await extract(zip, undefined, hooks)
      expect([one, two, three]).toEqual([at('a', 'a'), at('b', 'a'), at('a', 'a (2)')])
      expect(readFileSync(join(one, '-rf ü 日本 [x] & $(1).txt'), 'utf8')).toBe('odd')
      expect(readFileSync(join(one, 'sub', 'two.txt'), 'utf8')).toBe('2')
      expect([...left(at('a')), ...left(at('b'))]).toEqual([])
    })
    it('an archive of one folder is that folder, and undo recycles it unless it was worked on', async () => {
      const zip = await compress([at('a', 'sub')], hooks)
      const out = await extract(zip, at('b'), hooks)
      expect(out).toBe(at('b', 'sub'))
      expect(readFileSync(join(out, 'two.txt'), 'utf8')).toBe('2')
      await undoLast(hooks)
      expect(existsSync(out)).toBe(false)
      const again = await extract(zip, at('b'), hooks)
      writeFileSync(join(again, 'two.txt'), 'worked on')
      await expect(undoLast(hooks)).rejects.toThrow(/changed since/)
      expect(readFileSync(join(again, 'two.txt'), 'utf8')).toBe('worked on')
    })
    it('a broken one, and one that reaches out of its folder, leave nothing behind', async () => {
      writeFileSync(at('b', 'broken.zip'), 'not a zip'); writeFileSync(at('b', 'evil.zip'), zipOf('../../escaped.txt', 'evil'))
      await expect(extract(at('b', 'broken.zip'), undefined, hooks)).rejects.toThrow()
      await expect(extract(at('b', 'evil.zip'), undefined, hooks)).rejects.toThrow()
      expect(existsSync(at('escaped.txt')) || existsSync(at('b', 'escaped.txt'))).toBe(false)
      expect(readdirSync(at('b')).sort()).toEqual(['broken.zip', 'evil.zip', 'one.txt'])
      writeFileSync(at('b', 'fine.zip'), zipOf('ok.txt', 'fine')) // the same maker with a harmless name works: the refusal above is about the name
      expect(readFileSync(join(await extract(at('b', 'fine.zip'), undefined, hooks), 'ok.txt'), 'utf8')).toBe('fine')
    })
    it('what comes out of a download is still marked as one', async () => {
      const zip = await compress([at('a', 'sub')], hooks)
      expect(() => readFileSync(join(at('a', 'sub'), 'two.txt:Zone.Identifier'))).toThrow()
      writeFileSync(`${zip}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
      expect(readFileSync(join(await extract(zip, at('b'), hooks), 'two.txt:Zone.Identifier'), 'utf8')).toContain('ZoneId=3')
    })
    it('says when one is locked with a password', async () => {
      const zip = zipOf('x.txt', 'x'); zip.writeUInt16LE(1, 6)
      writeFileSync(at('b', 'locked.zip'), zip)
      await expect(extract(at('b', 'locked.zip'), undefined, hooks)).rejects.toThrow(/password/)
    })
    it('stopped, or asked of two folders at once, it makes nothing', async () => {
      const zip = await compress([at('a', 'sub')], hooks)
      await expect(extract(zip, at('b'), { ...hooks, stopped: () => true })).rejects.toThrow(/Stopped/)
      await expect(compress([at('a', 'one.txt'), at('b', 'one.txt')], hooks)).rejects.toThrow(/different folders/)
      expect(readdirSync(at('b'))).toEqual(['one.txt'])
    })
  })
  it('stops a copy part way and leaves no half behind', async () => {
    let seen = 0
    const out = await transfer('copy', [at('a')], at('b'), 'ask', { ...hooks, stopped: () => seen > 1, progress: () => { seen += 1 } })
    expect(out.stopped).toBe(true)
    expect(existsSync(at('b', 'a'))).toBe(false)
  })
  it('saves an edited picture beside the original, never over it', async () => {
    writeFileSync(at('a', 'p.png'), 'original')
    expect(await saveImage(at('a', 'p.png'), 'png', new Uint8Array([1]))).toBe(at('a', 'p (edited).png'))
    expect(await saveImage(at('a', 'p.png'), 'gif', new Uint8Array([1]))).toBe(at('a', 'p.gif'))
    expect(readFileSync(at('a', 'p.png'), 'utf8')).toBe('original')
    await expect(saveImage(at('a', 'p.png'), 'exe', new Uint8Array([1]))).rejects.toThrow()
  })
  it('saves a crop as <name>-cropped beside the original, under a free name each time', async () => {
    writeFileSync(at('a', 'p.jpeg'), 'original')
    expect(await saveImage(at('a', 'p.jpeg'), 'jpeg', new Uint8Array([1]), true)).toBe(at('a', 'p-cropped.jpeg'))
    expect(await saveImage(at('a', 'p.jpeg'), 'jpeg', new Uint8Array([2]), true)).toBe(at('a', 'p-cropped-2.jpeg'))
    expect(await saveImage(at('a', 'p.jpeg'), 'jpeg', new Uint8Array([3]), true)).toBe(at('a', 'p-cropped-3.jpeg'))
    expect([...readFileSync(at('a', 'p-cropped.jpeg'))]).toEqual([1])
    expect(readFileSync(at('a', 'p.jpeg'), 'utf8')).toBe('original')
  })
  it('checks a proposal line by line and applies only what is sound', async () => {
    const plan = [
      { kind: 'folder' as const, to: at('sorted') },
      { kind: 'move' as const, from: at('a', 'one.txt'), to: at('sorted', 'first.txt') },
      { kind: 'move' as const, from: at('a', 'one.txt'), to: at('sorted', 'again.txt') },
      { kind: 'move' as const, from: at('a', 'sub', 'two.txt'), to: at('b', 'one.txt') },
      { kind: 'trash' as const, from: homedir() },
      { kind: 'format' as never, from: at('b') }
    ]
    const checked = await checkChanges(plan)
    expect(checked.map(c => Boolean(c.problem))).toEqual([false, false, true, true, true, true])
    expect(existsSync(at('sorted'))).toBe(false) // a check changes nothing
    const out = await applyChanges(plan, hooks)
    expect(out.done).toHaveLength(2)
    expect(readFileSync(at('sorted', 'first.txt'), 'utf8')).toBe('new')
    expect(readFileSync(at('b', 'one.txt'), 'utf8')).toBe('old')
    await undoLast(hooks)
    expect(existsSync(at('a', 'one.txt'))).toBe(true)
  })
})
