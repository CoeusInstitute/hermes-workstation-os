// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { miniOf, readsLikeSecrets, textPage, wordPage } from '../src/main/fxMini'
import { forgetAsked, useAsked } from '../src/renderer/explorer/asked'
import { ago, FolderArt } from '../src/renderer/explorer/FolderArt'
import { strokeFor } from '../src/renderer/explorer/icons'
import { fills, Thumb } from '../src/renderer/explorer/Thumb'
import { ATTR, type FxEntry, type FxPeek, holdsSecrets, isSecret, pickShown, thumbUrl } from '../src/shared/explorer'

const file = (name: string, mtime = 1, more: Partial<FxEntry> = {}): FxEntry => ({ name, path: `C:\\t\\${name}`, dir: false, size: 10, mtime, attr: 32, ext: name.includes('.') ? name.split('.').pop()!.toLowerCase() : '', ...more })
const names = (list: FxEntry[]) => list.map(e => e.name)
afterEach(() => { cleanup(); forgetAsked() })

describe('the files that stand for a folder', () => {
  it('are photos in a folder of photos, whatever else lies there', () => {
    expect(names(pickShown([...Array.from({ length: 9 }, (_, i) => file(`p${i}.jpg`, i)), file('note.docx', 99)], 3))).toEqual(['p8.jpg', 'p7.jpg', 'p6.jpg'])
  })
  it('are a mix in a mixed folder, and the README before other notes', () => {
    expect(names(pickShown([file('a.png'), file('b.docx'), file('CHANGELOG.md', 9), file('README.md', 1), file('x.ts', 5)], 3))).toEqual(['a.png', 'b.docx', 'README.md'])
  })
  it('never are secrets, hidden files, files only in the cloud, empty files or lock files', () => {
    expect(pickShown([file('passwords.txt'), file('.env'), file('h.png', 1, { attr: ATTR.hidden }), file('c.png', 1, { attr: ATTR.cloud }), file('e.png', 1, { size: 0 }), file('package-lock.json')], 3)).toEqual([])
  })
  it('are never settings, and loose notes only when there is nothing better', () => {
    expect(names(pickShown([file('config.json', 9), file('app.yaml', 8), file('notes.txt', 7), file('main.py', 1)], 3))).toEqual(['main.py', 'notes.txt'])
  })
  it('show one picture once, and no compiler output as a 3D model', () => {
    expect(names(pickShown([file('logo.svg', 3), file('logo.png', 2), file('core.obj', 9), file('part.stl', 1)], 2))).toEqual(['logo.svg', 'part.stl'])
  })
})

describe('secrets are not pictured', () => {
  it('by name, and an ordinary name is left alone', () => {
    for (const n of ['.env', '.env.local', 'API keys.txt', 'Microsoft Edge Passwords.csv', 'proton-recovery-phrase.pdf', 'id_rsa', 'server.pem', '1password.docx', 'credentials.json']) expect(holdsSecrets(n), n).toBe(true)
    for (const n of ['Proposal.docx', 'keynote.pptx', 'monkey.txt', 'id_rsa.pub', 'password-screen.png', 'environment.md', 'secretary.docx']) expect(holdsSecrets(n), n).toBe(false)
  })
  it('by what the text says, but code may name a password', () => {
    for (const t of ['router\npassword: hunter2hunter2', 'key sk-abcdefghijklmnopqrstuv', '"client_secret": "abcdef123"', 'url,username,password\nx,me,pw', 'url,username,password\r\nx,me,pw', 'Our logins\nUser\tPassword\nme\tpw', '| User | Password |', '**Password:** hunter2hunter2', 'SECRET_KEY=abcdef123', 'aws_secret_access_key = abcdef123', '"token": "abcdef123"', 'postgres://me:hunter2@db/x']) expect(readsLikeSecrets(t), t).toBe(true)
    expect(readsLikeSecrets('const password = readPassword()', true)).toBe(false)
    expect(readsLikeSecrets('const k = "sk-abcdefghijklmnopqrstuv"', true)).toBe(true)
    for (const t of ['Reset your password from the menu.', 'Enter your username, password, and email.', 'The token count was high: see below', 'Secrets: Supabase Vault', 'API_KEY=your-key-here', 'postgresql://me:<DB_PASSWORD>@host/db', 'token: ${TOKEN_VALUE}']) expect(readsLikeSecrets(t), t).toBe(false)
  })
  it('by the folder they lie in', () => {
    expect(isSecret('C:\\t\\Recovery codes\\google.txt')).toBe(true)
    expect(isSecret('C:\\t\\Recovery codes\\deeper\\google.txt')).toBe(false)
    expect(pickShown([{ ...file('google.docx'), path: 'C:\\Recovery codes\\google.docx' }], 3)).toEqual([])
  })
})

describe('the first page of a Word file', () => {
  const W = (body: string) => `<w:document><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="720" w:right="1080" w:bottom="720" w:left="1080"/></w:sectPr></w:body></w:document>`
  const styles = '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"></w:style><w:style w:type="paragraph" w:styleId="H"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:color w:val="125888"/><w:sz w:val="40"/></w:rPr></w:style></w:styles>'
  const p = (text: string, pPr = '', rPr = '') => `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:rPr>${rPr}</w:rPr>${text}</w:r></w:p>`
  const t = (s: string) => `<w:t>${s}</w:t>`
  it('has the sizes, colours and places its styles and runs give, in any unit', () => {
    const page = wordPage(W(p(t('Title'), '<w:pStyle w:val="H"/>') + p(t('Small &amp; grey'), '', '<w:color w:val="616161"/><w:sz w:val="6mm"/><w:b w:val="0"/>')), styles, undefined)
    expect(page).toMatchObject({ kind: 'page', width: 612, height: 792, pad: [36, 54, 36, 54], blocks: [{ align: 'center', runs: [{ text: 'Title', size: 20, bold: true, color: '125888' }] }, { runs: [{ text: 'Small & grey', color: '616161' }] }] })
    expect((page as any).blocks[1].runs[0].size).toBeCloseTo(17.01)
  })
  it('keeps the shading and widths of a table', () => {
    const cell = (w: number, fill: string) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:shd w:fill="${fill}"/></w:tcPr>${p(t('x'))}</w:tc>`
    expect(wordPage(W(`<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell(2000, '09283F')}${cell(4000, 'auto')}</w:tr></w:tbl>`), styles, undefined))
      .toMatchObject({ blocks: [{ kind: 'table', rows: [{ cells: [{ width: 100, fill: '09283F' }, { width: 200 }] }] }] })
  })
  it('ends where the page ends, and is nothing for a file without a word', () => {
    const page = wordPage(W(p(t('one')) + p('<w:br w:type="page"/>') + p(t('two'))), styles, undefined)
    expect(JSON.stringify(page)).toContain('one')
    expect(JSON.stringify(page)).not.toContain('two')
    expect(wordPage(W(p('')), styles, undefined)).toBeNull()
    expect(wordPage('', '', undefined)).toBeNull()
  })
})

describe('text files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fx-mini-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const put = (name: string, text: string) => { writeFileSync(join(dir, name), text); return miniOf(join(dir, name)) }
  it('are drawn as a page, as code or as a table, and secrets, empty and broken ones not at all', async () => {
    expect(await put('a.md', '---\nx: 1\n---\n# Head\n![b](c.png)\n- item')).toMatchObject({ kind: 'page', blocks: [{ runs: [{ text: 'Head', bold: true }] }, { list: true, runs: [{ text: 'item' }] }] })
    expect(await put('a.ts', 'const a = 1')).toEqual({ kind: 'code', text: 'const a = 1' })
    expect(await put('a.csv', 'n,m\n1,2')).toEqual({ kind: 'grid', rows: [['n', 'm'], ['1', '2']] })
    for (const [name, text] of [['empty.txt', ''], ['n.txt', 'password: hunter2hunter2'], ['my passwords.md', 'plain'], ['raw.bin2', 'a\0b'], ['r.rtf', '{\\rtf1 hello}'], ['bad.docx', 'no zip']]) expect(await put(name, text), name).toBeNull()
  })
  it('keep the blank lines of plain text between its lines', () => { expect((textPage('a\n\nb', false) as any).blocks.map((b: any) => b.runs[0].text)).toEqual(['a', ' ', 'b']) })
})

describe('a tile', () => {
  const peek = (more: Partial<FxPeek>): FxPeek => ({ files: 0, folders: 0, bytes: 0, git: false, kinds: [], newest: [], show: [], ...more })
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() })
  beforeEach(() => { (window as any).fx = { mini: vi.fn().mockResolvedValue({ kind: 'code', text: 'hello' }), peek: vi.fn() } })
  it('falls from Windows\' picture to the contents, and only then to the program\'s icon and a drawn one', async () => {
    const { container } = render(<Thumb e={file('a.ts')} px={256} icon={60} w={180} h={140} />)
    fireEvent.error(container.querySelector('img')!)
    await settle()
    expect(container.querySelector('[data-fx-mini="code"]')?.textContent).toBe('hello')
    ;(window as any).fx.mini.mockResolvedValue(null)
    const other = render(<Thumb e={file('b.ts')} px={256} icon={60} w={180} h={140} />).container
    fireEvent.error(other.querySelector('img')!)
    await settle()
    expect(other.querySelector('img')!.getAttribute('src')).toContain('app=1')
    fireEvent.error(other.querySelector('img')!)
    expect(other.querySelector('svg')).toBeTruthy()
  })
  it('asks for no picture of a secret, and reads no file that is only in the cloud', async () => {
    const { container } = render(<Thumb e={file('passwords.pdf')} px={256} icon={60} w={180} h={140} />)
    expect(container.querySelector('img')!.getAttribute('src')).toContain('app=1')
    const cloud = render(<Thumb e={file('c.ts', 1, { attr: ATTR.cloud })} px={256} icon={60} w={180} h={140} />).container
    fireEvent.error(cloud.querySelector('img')!)
    await settle()
    expect((window as any).fx.mini).not.toHaveBeenCalled()
  })
  it('of a folder shows its files and their number; an empty one says so', async () => {
    const folder = (name: string) => file(name, 1, { dir: true, ext: '' })
    ;(window as any).fx.peek.mockResolvedValue(peek({ files: 3, folders: 1, git: true, show: [file('a.png'), file('b.pdf'), file('c.png')] }))
    const { container } = render(<FolderArt e={folder('one')} w={196} h={154} />)
    await settle()
    expect(container.querySelector('[data-fx-folder="3"]')?.textContent).toBe('4 items')
    expect(container.querySelector('[aria-label="Git repository"]')).toBeTruthy()
    ;(window as any).fx.peek.mockResolvedValue(peek({}))
    const empty = render(<FolderArt e={folder('two')} w={196} h={154} />).container
    await settle()
    expect(empty.textContent).toBe('Empty')
  })
})

describe('what was asked', () => {
  const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() })
  function Ask({ k, ask }: { k: string; ask: () => Promise<string | null> }) { const a = useAsked(k, ask); return <i>{a === undefined ? 'waiting' : String(a)}</i> }
  it('is asked again after a failure, on the next look', async () => {
    const ask = vi.fn().mockRejectedValueOnce(new Error('stopped')).mockResolvedValue('yes')
    const one = render(<Ask k="f" ask={ask} />)
    await settle()
    expect(one.container.textContent).toBe('null') // fallback icon shows; not stuck blank
    expect(ask).toHaveBeenCalledTimes(1)
    one.unmount()
    const two = render(<Ask k="f" ask={ask} />)
    await settle()
    expect(two.container.textContent).toBe('yes')
    expect(ask).toHaveBeenCalledTimes(2)
  })
  it('is asked again when its answer was let go to make room', async () => {
    const ask = vi.fn().mockResolvedValue('here')
    const { container, rerender } = render(<Ask k="old" ask={ask} />)
    await settle()
    const crowd = render(<>{Array.from({ length: 1500 }, (_, i) => <Ask key={i} k={`n${i}`} ask={() => Promise.resolve('x')} />)}</>)
    await act(async () => { await new Promise(r => setTimeout(r, 200)) })
    crowd.unmount()
    rerender(<Ask k="old" ask={ask} />)
    await settle()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(container.textContent).toBe('here')
  })
  it('of a folder with very many files is answered at once', () => {
    const many = Array.from({ length: 60_000 }, (_, i) => file(`p${i}.jpg`, i)), from = performance.now()
    expect(pickShown(many, 3)).toHaveLength(3)
    expect(performance.now() - from).toBeLessThan(1500)
  })
})

describe('measures', () => {
  it('an icon\'s line is a unit thinner where it is large and never under a pixel where it was one', () => {
    expect(strokeFor(15)).toBe(1.5)
    expect(strokeFor(96)).toBe(0.5)
    for (const size of [16, 24, 40, 48, 96, 200]) expect((strokeFor(size) * size) / 24).toBeGreaterThanOrEqual(1)
  })
  it('a wide logo and a small icon are shown whole in a sheet, a photo fills it', () => {
    expect(fills(900, 120, 84, 74)).toBe(false)
    expect(fills(16, 16, 84, 74)).toBe(false)
    expect(fills(256, 192, 84, 74)).toBe(true)
  })
  it('the address of a program\'s icon is not that of a picture', () => { expect(thumbUrl({ path: 'C:\\a.psd', mtime: 1 }, 256, true)).toBe('hw-file://thumb/C:/a.psd?s=256&v=1&app=1') })
  it('says how long ago', () => { expect([ago(0, 30_000), ago(0, 3_600_000 * 5), ago(0, 86_400_000 * 40)]).toEqual(['now', '5 h', '1 mo']) })
})
